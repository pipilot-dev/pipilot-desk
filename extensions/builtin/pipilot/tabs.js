// Tabs of ours from the last session that nobody looked at yet: the IDE makes their page only then. Opening the same page
// again would leave two of it.

/** Closes those of one kind; the caller opens a fresh one in their place. */
exports.closeSleeping = (vscode, kind) => {
	const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) => String(input?.viewType ?? '').endsWith(kind));
	return tabs.length ? vscode.window.tabGroups.close(tabs).then(undefined, () => {}) : undefined;
};
