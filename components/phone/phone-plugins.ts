/**
 * PLUGINS ON A PHONE (fork). Three core plugins are phone-ready: Flashcards
 * and Rich code blocks (owner's plan, docs/fork/plans/phone-plugins-plan.md, decisions
 * 1-3 and 11), and Coding questions (the owner's decisions at the upstream
 * 0.8.0 merge: its questions and practice problems are answered on a phone;
 * it has no page and no settings page). Every other plugin stays hidden in
 * the phone layout, as at the upstream 0.6.0 merge:
 *   - the ways in: only Flashcards' session-list entry shows
 *     (PHONE_SIDEBAR_ENTRIES). The lesson's top-bar plugin buttons, the
 *     graph's plugin buttons and every other session-list entry stay hidden
 *     by app/phone.css;
 *   - a plugin page opened on a phone renders for a phone-ready plugin and
 *     shows one sentence for any other (components/phone/phone-plugin-page.tsx);
 *   - Settings lists Core plugins after Account; no Community plugins row and
 *     no plugin's own page (a phone-ready plugin's page opens from its
 *     settings button on Core plugins, and its back arrow returns there). A
 *     link to a page a phone has (PHONE_SETTINGS_PAGES) opens it; a link to
 *     any other plugin section lands on the list
 *     (components/settings/settings-dialog.tsx). Coding questions' switch
 *     works there, with no settings button (it has no settings page). On the
 *     Core plugins page the other core plugins read "Disabled", with their
 *     switch off, greyed and unchangeable, and their settings button hidden
 *     (components/settings/plugin-enable-controls.tsx). Obsidian is a group
 *     inside Cloud (phoneSettingsSection below);
 *   - a plugin question the teacher asks, and a plugin's practice problem,
 *     are parked (components/phone/parked-plugin-question.tsx), with a way
 *     to dismiss the question; Coding questions' are not
 *     (PHONE_ANSWERABLE_PLUGINS): its own editor is mounted.
 *
 * The phone layouts of the plugins' own screens live in
 * app/phone-flashcards.css, app/phone-rich-code-blocks.css and
 * app/phone-coding-questions.css (with components/phone/coding-questions-touch.tsx).
 *
 * Kept free of component imports, so Settings and the tests can read it
 * without loading the plugin machinery.
 */

/** The plugins that work in the phone layout, by id. */
export const PHONE_READY_PLUGINS: readonly string[] = ["flashcards", "rich-code-blocks", "coding-questions"];

/** The phone-ready plugins whose own Settings page a phone opens, from the
 *  settings button on Core plugins. Coding questions has no settings page,
 *  so a phone shows it no settings button. */
export const PHONE_SETTINGS_PAGES: readonly string[] = ["flashcards", "rich-code-blocks"];

/** The plugins whose questions and practice problems a phone answers: their
 *  own editor is mounted in the dock. Every other plugin's are parked. */
export const PHONE_ANSWERABLE_PLUGINS: readonly string[] = ["coding-questions"];

/** The session-list entries shown on a phone, by their `data-plugin-action`
 *  key (`<plugin id>/<placement id>`, components/plugin-chrome.tsx). Every
 *  other plugin entry is hidden there; app/phone.css names these, and a test
 *  keeps the two equal. */
export const PHONE_SIDEBAR_ENTRIES: readonly string[] = ["flashcards/open-sidebar"];

export function isPhoneReadyPlugin(pluginId: string): boolean {
	return PHONE_READY_PLUGINS.includes(pluginId);
}

/** Is a question or practice problem of this plugin answered on a phone
 *  (not parked)? Keyed by the snapshot's `pluginId`. */
export function isPhoneAnswerablePlugin(pluginId: string): boolean {
	return PHONE_ANSWERABLE_PLUGINS.includes(pluginId);
}

/** The owner's wording for a plugin page opened on a phone. */
export const PLUGIN_PAGE_PHONE_TEXT = "Open this on a computer.";

/** The owner's wording in place of a plugin question's box on a phone. */
export const PARKED_PLUGIN_QUESTION_TEXT = "This question needs a bigger screen. Open this session on a computer to answer it.";

/** The button under that sentence: upstream's own words for dismissing a
 *  plugin question (its dock shows them when the plugin is switched off). */
export const DISMISS_PLUGIN_QUESTION_TEXT = "Dismiss question";

/** The owner's wording in place of a plugin's practice problem on a phone. */
export const PARKED_PLUGIN_PROBLEM_TEXT = "This problem needs a bigger screen. Open this session on a computer to answer it.";

/** Settings sections that belong to plugins: the two management rows and
 *  every plugin's own page (`plugin:<id>`). */
export function isPluginSettingsSection(section: string): boolean {
	return section === "core-plugins" || section === "plugins" || section.startsWith("plugin:");
}

/** A plugin section a phone doesn't list: Community plugins, and the own
 *  page of every plugin but those in PHONE_SETTINGS_PAGES. A link to one
 *  lands on the section list. Core plugins and those pages open. */
export function isPhoneHiddenSettingsSection(section: string): boolean {
	if (!isPluginSettingsSection(section)) return false;
	if (section === "core-plugins") return false;
	return !(section.startsWith("plugin:") && PHONE_SETTINGS_PAGES.includes(section.slice("plugin:".length)));
}

/** On the Core plugins page on a phone: a core plugin that isn't phone-ready
 *  reads as off there ("Disabled", its switch off), greyed and unchangeable,
 *  and has no settings button (owner's ask). Display only: nothing is
 *  written, and the plugin stays on for a tablet or a computer. */
export function isPhoneLockedPlugin(phone: boolean, plugin: { id: string; origin: string }): boolean {
	return phone && plugin.origin === "core" && !isPhoneReadyPlugin(plugin.id);
}

/** On a phone a plugin's settings button shows only where its page opens
 *  there (PHONE_SETTINGS_PAGES): a button that would land on the list is
 *  not shown. Off a phone every plugin that is on keeps its button. */
export function phoneShowsSettingsLink(phone: boolean, pluginId: string): boolean {
	return !phone || PHONE_SETTINGS_PAGES.includes(pluginId);
}

/** Settings on a phone (owner's ask, "getting very cramped"): the list has
 *  no row of its own for Obsidian, which is a group inside Cloud there, and
 *  no row for a plugin's own page, which opens from its settings button on
 *  Core plugins. The section a phone shows for `section`: Cloud for
 *  Obsidian, the section itself otherwise. */
export function phoneSettingsSection(section: string): string {
	return section === "obsidian" ? "cloud" : section;
}

/** Where a phone's back arrow goes from `section`: a plugin's own page goes
 *  back to Core plugins (owner's choice), everything else to the list. */
export function phoneSettingsBack(section: string): "core-plugins" | "list" {
	return section.startsWith("plugin:") ? "core-plugins" : "list";
}
