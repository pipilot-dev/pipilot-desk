//! What goes along with a message: images, pasted, dropped, picked or sent by the browser tab and made small enough for the
//! model, and other files by their paths.

use std::io::Cursor;
use std::path::Path;
use std::sync::Arc;

use base64::Engine as _;
use gpui::{AppContext as _, ClipboardEntry, ClipboardItem, Context, Image, ImageFormat};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage, codecs::jpeg::JpegEncoder};

use super::Chat;

const MOST: usize = 5;
const MOST_FILES: usize = 10;
/// The longest side the model looks at.
const SIDE: u32 = 1568;
/// Nobody means to send more than this, and decoding it would take long.
const LARGEST: u64 = 60 * 1024 * 1024;

pub struct Picture {
    pub image: Arc<Image>,
    /// As it is sent: a JPEG in base64.
    pub data: String,
}

pub(super) fn shrink(bytes: Vec<u8>) -> anyhow::Result<Picture> {
    let mut decoder = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?.into_decoder()?;
    let orientation = decoder.orientation()?;
    let mut picture = DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(orientation);
    if picture.width().max(picture.height()) > SIDE {
        picture = picture.resize(SIDE, SIDE, image::imageops::FilterType::CatmullRom);
    }
    // JPEG has no transparency: what shows through is white.
    let picture = picture.to_rgba8();
    let flat = RgbImage::from_fn(picture.width(), picture.height(), |x, y| {
        let [r, g, b, a] = picture.get_pixel(x, y).0;
        image::Rgb([r, g, b].map(|channel| ((u32::from(channel) * u32::from(a) + 255 * (255 - u32::from(a))) / 255) as u8))
    });
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 86).encode_image(&flat)?;
    Ok(Picture { data: base64::engine::general_purpose::STANDARD.encode(&jpeg), image: Arc::new(Image::from_bytes(ImageFormat::Jpeg, jpeg)) })
}

fn is_image(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str()).is_some_and(|extension| matches!(extension.to_lowercase().as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"))
}

impl Chat {
    fn add_picture(&mut self, read: impl FnOnce() -> anyhow::Result<Vec<u8>> + Send + 'static, cx: &mut Context<Self>) {
        let picture = cx.background_spawn(async move { shrink(read()?) });
        cx.spawn(async move |chat, cx| {
            let picture = picture.await;
            let _ = chat.update(cx, |chat, cx| {
                match picture {
                    Ok(picture) if chat.pictures.len() < MOST => chat.pictures.push(picture),
                    Ok(_) => {}
                    Err(error) => eprintln!("[chat] image: {error:#}"),
                }
                chat.focus_soon = true;
                cx.notify();
            });
        })
        .detach();
    }

    pub fn take_data_url(&mut self, url: &str, cx: &mut Context<Self>) {
        let Some((_, data)) = url.split_once(";base64,") else { return };
        let data = data.to_owned();
        self.add_picture(move || Ok(base64::engine::general_purpose::STANDARD.decode(data)?), cx);
    }

    pub fn take_paths(&mut self, paths: &[std::path::PathBuf], cx: &mut Context<Self>) -> bool {
        let images: Vec<_> = paths.iter().filter(|path| is_image(path)).cloned().collect();
        for path in images.iter().take(MOST).cloned() {
            self.add_picture(
                move || {
                    anyhow::ensure!(std::fs::metadata(&path)?.len() <= LARGEST, "{} is too large", path.display());
                    Ok(std::fs::read(path)?)
                },
                cx,
            );
        }
        let mut taken = !images.is_empty();
        for path in paths.iter().filter(|path| !is_image(path) && path.is_file()) {
            if self.files.len() < MOST_FILES && !self.files.contains(path) {
                self.files.push(path.clone());
            }
            taken = true;
        }
        cx.notify();
        taken
    }

    /// The images of what is pasted; false when it has none.
    pub fn take_images(&mut self, item: &ClipboardItem, cx: &mut Context<Self>) -> bool {
        let mut taken = false;
        for entry in &item.entries {
            match entry {
                ClipboardEntry::Image(image) => {
                    let bytes = image.bytes.clone();
                    self.add_picture(move || Ok(bytes), cx);
                    taken = true;
                }
                ClipboardEntry::ExternalPaths(paths) => taken |= self.take_paths(paths.paths(), cx),
                ClipboardEntry::String(_) => {}
            }
        }
        taken
    }
}
