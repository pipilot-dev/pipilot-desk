// Every text colour of the PiPilot themes is readable on the backgrounds it is drawn on (WCAG 2.2: 4.5 for text, 3 for
// large marks, icons and text that is dimmed on purpose).
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = join(import.meta.dir, '../../../extensions/builtin/pipilot-theme');
type Rgb = [number, number, number, number];
const parse = (hex: string): Rgb => { const h = hex.slice(1).length < 6 ? [...hex.slice(1)].map(c => c + c).join('') : hex.slice(1); return [0, 2, 4, 6].map(i => i < h.length ? parseInt(h.slice(i, i + 2), 16) / 255 : 1) as Rgb; };
const over = (top: Rgb, under: Rgb): Rgb => [0, 1, 2].map(i => top[i] * top[3] + under[i] * (1 - top[3])).concat(1) as Rgb;
const light = ([r, g, b]: Rgb) => [r, g, b].map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a: Rgb, b: Rgb) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// foreground, the backgrounds under it from the top one down, and the least contrast
const S = 'sideBar.background', E = 'editor.background';
const pairs: [string, string[], number][] = [
	['foreground', [S], 4.5], ['foreground', [E], 4.5], ['descriptionForeground', [S], 4.5], ['descriptionForeground', [E], 4.5], ['errorForeground', [E], 4.5], ['icon.foreground', [S], 3],
	['editor.foreground', [E], 4.5], ['editor.foreground', ['editor.selectionBackground', E], 4.5], ['editor.foreground', ['editor.findMatchBackground', E], 4.5], ['editor.foreground', ['editor.findMatchHighlightBackground', E], 4.5], ['editor.foreground', ['editor.lineHighlightBackground', E], 4.5],
	['editorLineNumber.foreground', [E], 3], ['editorLineNumber.activeForeground', [E], 4.5], ['editorCodeLens.foreground', [E], 3], ['editorInlayHint.foreground', ['editorInlayHint.background', E], 3], ['editorGhostText.foreground', [E], 3],
	['titleBar.activeForeground', ['titleBar.activeBackground'], 4.5], ['titleBar.inactiveForeground', ['titleBar.inactiveBackground'], 3], ['commandCenter.foreground', ['commandCenter.background', 'titleBar.activeBackground'], 4.5],
	['activityBar.foreground', ['activityBar.background'], 4.5], ['activityBar.inactiveForeground', ['activityBar.background'], 3], ['activityBarBadge.foreground', ['activityBarBadge.background'], 4.5], ['badge.foreground', ['badge.background'], 4.5],
	['sideBar.foreground', [S], 4.5], ['sideBarTitle.foreground', [S], 4.5], ['sideBarSectionHeader.foreground', ['sideBarSectionHeader.background', S], 4.5],
	['list.activeSelectionForeground', ['list.activeSelectionBackground', S], 4.5], ['list.inactiveSelectionForeground', ['list.inactiveSelectionBackground', S], 4.5], ['list.hoverForeground', ['list.hoverBackground', S], 4.5], ['list.highlightForeground', [S], 4.5], ['list.focusForeground', ['list.focusBackground', S], 4.5],
	['tab.activeForeground', ['tab.activeBackground'], 4.5], ['tab.inactiveForeground', ['tab.inactiveBackground', 'editorGroupHeader.tabsBackground'], 4.5], ['tab.unfocusedActiveForeground', ['tab.activeBackground'], 3], ['tab.unfocusedInactiveForeground', ['tab.inactiveBackground', 'editorGroupHeader.tabsBackground'], 3], ['breadcrumb.foreground', [E], 4.5],
	['input.foreground', ['input.background'], 4.5], ['input.placeholderForeground', ['input.background'], 4.5], ['dropdown.foreground', ['dropdown.background'], 4.5], ['checkbox.foreground', ['checkbox.background'], 4.5],
	['button.foreground', ['button.background'], 4.5], ['button.foreground', ['button.hoverBackground'], 4.5], ['button.secondaryForeground', ['button.secondaryBackground', E], 4.5], ['button.secondaryForeground', ['button.secondaryHoverBackground', E], 4.5], ['extensionButton.prominentForeground', ['extensionButton.prominentBackground'], 4.5],
	['menu.foreground', ['menu.background'], 4.5], ['menu.selectionForeground', ['menu.selectionBackground', 'menu.background'], 4.5], ['menubar.selectionForeground', ['menubar.selectionBackground', 'titleBar.activeBackground'], 4.5],
	['quickInput.foreground', ['quickInput.background'], 4.5], ['quickInputList.focusForeground', ['quickInputList.focusBackground', 'quickInput.background'], 4.5], ['pickerGroup.foreground', ['quickInput.background'], 4.5], ['keybindingLabel.foreground', ['keybindingLabel.background', 'quickInput.background'], 4.5],
	['notifications.foreground', ['notifications.background'], 4.5], ['notificationLink.foreground', ['notifications.background'], 4.5], ['notificationCenterHeader.foreground', ['notificationCenterHeader.background', 'notifications.background'], 4.5],
	['editorWidget.foreground', ['editorWidget.background'], 4.5], ['editorSuggestWidget.foreground', ['editorSuggestWidget.background'], 4.5], ['editorSuggestWidget.selectedForeground', ['editorSuggestWidget.selectedBackground', 'editorSuggestWidget.background'], 4.5], ['editorSuggestWidget.highlightForeground', ['editorSuggestWidget.background'], 4.5], ['editorHoverWidget.foreground', ['editorHoverWidget.background'], 4.5],
	['statusBar.foreground', ['statusBar.background'], 4.5], ['statusBar.debuggingForeground', ['statusBar.debuggingBackground'], 4.5], ['statusBar.noFolderForeground', ['statusBar.noFolderBackground'], 4.5], ['statusBarItem.prominentForeground', ['statusBarItem.prominentBackground', 'statusBar.background'], 4.5], ['statusBarItem.remoteForeground', ['statusBarItem.remoteBackground', 'statusBar.background'], 4.5], ['statusBarItem.errorForeground', ['statusBarItem.errorBackground'], 4.5], ['statusBarItem.warningForeground', ['statusBarItem.warningBackground'], 4.5],
	['panelTitle.activeForeground', ['panel.background'], 4.5], ['panelTitle.inactiveForeground', ['panel.background'], 4.5], ['textLink.foreground', [E], 4.5], ['textLink.foreground', [S], 4.5], ['textLink.activeForeground', [E], 4.5], ['textPreformat.foreground', ['textPreformat.background', E], 4.5],
	['banner.foreground', ['banner.background'], 4.5], ['banner.iconForeground', ['banner.background'], 3], ['peekViewTitleLabel.foreground', ['peekViewTitle.background'], 4.5], ['peekViewResult.fileForeground', ['peekViewResult.background'], 4.5], ['peekViewResult.lineForeground', ['peekViewResult.background'], 4.5],
	['settings.headerForeground', [E], 4.5], ['settings.textInputForeground', ['settings.textInputBackground'], 4.5], ['settings.dropdownForeground', ['settings.dropdownBackground'], 4.5], ['settings.numberInputForeground', ['settings.numberInputBackground'], 4.5], ['settings.checkboxForeground', ['settings.checkboxBackground'], 4.5],
	...['modified', 'added', 'deleted', 'untracked', 'renamed', 'conflicting', 'stageModified'].map((kind): [string, string[], number] => [`gitDecoration.${kind}ResourceForeground`, [S], 4.5]), ['gitDecoration.ignoredResourceForeground', [S], 3],
	['terminal.foreground', ['terminal.background'], 4.5], ...['Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'BrightRed', 'BrightGreen', 'BrightYellow', 'BrightBlue', 'BrightMagenta', 'BrightCyan'].map((name): [string, string[], number] => [`terminal.ansi${name}`, ['terminal.background'], 4.5]), ['terminal.ansiBrightBlack', ['terminal.background'], 3], ['terminal.foreground', ['terminal.selectionBackground', 'terminal.background'], 4.5],
	['editorError.foreground', [E], 3], ['editorWarning.foreground', [E], 3], ['editorInfo.foreground', [E], 3], ['charts.red', [E], 3], ['charts.green', [E], 3], ['charts.blue', [E], 3], ['charts.yellow', [E], 3], ['charts.orange', [E], 3], ['charts.purple', [E], 3],
	['inputValidation.errorForeground', ['inputValidation.errorBackground'], 4.5], ['inputValidation.warningForeground', ['inputValidation.warningBackground'], 4.5], ['inputValidation.infoForeground', ['inputValidation.infoBackground'], 4.5],
	...[1, 2, 3, 4, 5, 6].map((n): [string, string[], number] => [`editorBracketHighlight.foreground${n}`, [E], 3]),
];

for (const { path, label } of JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).contributes.themes) {
	const { colors, tokenColors } = JSON.parse(readFileSync(join(folder, path), 'utf8'));
	// A colour the theme leaves out comes from VS Code's defaults, which were chosen for other backgrounds.
	test(`${label} names every colour that text is drawn with`, () => {
		expect([...new Set(pairs.flatMap(([text, under]) => [text, ...under]))].filter(key => !colors[key])).toEqual([]);
	});
	test(`${label} is readable everywhere`, () => {
		const poor = pairs.filter(([text, under]) => [text, ...under].every(key => colors[key])).flatMap(([text, under, least]) => {
			const back = [...under].reverse().map(key => parse(colors[key])).reduce((below, top) => over(top, below));
			const found = ratio(over(parse(colors[text]), back), back);
			return found < least ? [`${text} on ${under[0]}: ${found.toFixed(2)}, needs ${least}`] : [];
		});
		for (const { scope, settings } of tokenColors) if (settings.foreground) {
			const back = parse(colors[E]);
			const found = ratio(over(parse(settings.foreground), back), back);
			if (found < (/comment/.test(String(scope)) ? 4 : 4.5)) poor.push(`${String(scope).slice(0, 50)}: ${found.toFixed(2)}`);
		}
		expect(poor).toEqual([]);
	});
}
