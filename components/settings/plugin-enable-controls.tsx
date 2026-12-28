"use client";

import { Settings } from "lucide-react";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Toggle } from "./controls";
// FORK (phone): on a phone only the phone-ready core plugins can be changed.
import { useIsPhone } from "@/components/phone/use-phone";
import { isPhoneLockedPlugin, phoneShowsSettingsLink } from "@/components/phone/phone-plugins";

/** The installed row and the catalog detail view use the same lifecycle controls. */
export function PluginEnableControls({ plugin, onSettings, settingsWhenDisabled = false }: { plugin: FrontendPlugin; onSettings: () => void; settingsWhenDisabled?: boolean }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	// FORK (phone): on a phone a core plugin that isn't phone-ready reads
	// as off (its switch off), greyed (app/phone.css) and unchangeable, with
	// no settings button. Display only: nothing is written. PluginRow's hint
	// reads "Disabled" for it. A phone-ready plugin with no page a phone
	// opens (Coding questions has no settings page) has a working switch and
	// no settings button there either.
	const phone = useIsPhone();
	const phoneLocked = isPhoneLockedPlugin(phone, info);
	const toggle = <Toggle label={`Enable ${name}`} checked={info.enabled && !phoneLocked} disabled={phoneLocked || !manager || plugin.busy || snapshot.refreshing || (info.origin === "community" && snapshot.communityChanging) || (info.restartRequired && !info.enabled) || (!info.manifest && !info.enabled)} onChange={enabled => { if (!phoneLocked) void manager?.setEnabled(info.id, enabled); }} />;
	return <>
		{(info.enabled || settingsWhenDisabled) && !phoneLocked && phoneShowsSettingsLink(phone, info.id) && <button type="button" data-phone="plugin-settings-link" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
			className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
		{phoneLocked ? <span data-phone="plugin-locked" className="contents">{toggle}</span> : toggle}
	</>;
}
