// One screen, one mouse and one browser tab: whoever uses them has them until its work ends, so that two agents never
// press into each other's page or app.
const BUSY = 'PiPilot is using it for something else right now. Do other parts first, or try again in a few minutes.';
/** Not used for this long, it is free again: an agent may think or wait for an answer much longer than it presses. */
const IDLE = 5 * 60_000;

module.exports = class Hold {
	constructor(computer) { this.device = computer; this.held = {}; }

	/** Takes the computer or the browser for `who`, unless another has it. */
	take(who, what = 'computer') {
		const held = this.held[what];
		if (held && held.who !== who && (held.at > Date.now() - IDLE || held.busy)) return false;
		this.held[what] = { who, at: Date.now(), busy: held?.who === who ? held.busy : 0 };
		return true;
	}
	async use(who, what, work) {
		if (!this.take(who, what)) return { error: BUSY };
		const held = this.held[what];
		held.busy++;
		try { return await work(); } finally { held.busy--; held.at = Date.now(); }
	}
	computer(who, request) { return this.use(who, 'computer', () => this.device.act(request)); }
	browser(who, work) { return this.use(who, 'browser', work); }
	/** The work of `who` is over. */
	release(who) {
		if (this.held.computer?.who === who) { delete this.held.computer; this.device.end(); }
		if (this.held.browser?.who === who) delete this.held.browser;
	}
	/** Who the Stop button over other apps stops. */
	get onComputer() { return this.held.computer?.who; }
};
