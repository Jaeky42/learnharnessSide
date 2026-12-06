"use client";

/**
 * The phone layout's page-wide pieces (cloud sync Phase 3), mounted once in
 * the root layout: the keyboard-aware height, press-and-hold menus and the window lock. The
 * keyboard-aware height does nothing outside the phone layout; press and hold
 * and the window lock hold on every touch screen in a browser (a tablet with
 * the computer layout too), and never in the desktop app. So does the Drawing
 * Pad's palm rejection (pad-palm.ts, owner's iPad). Flashcards' touch rules
 * (press and hold on its rows, the rename ✕, a focused box above the
 * keyboard) do nothing off the phone layout. So does keeping the keyboard up
 * for a tap beside the box being typed in (keep-keyboard.ts), and Coding
 * questions' typing state and indent row (coding-questions-touch.tsx, touch
 * phone only).
 */

import { useEffect } from "react";
import { CodingIndentRow, installCodingQuestionsTouch } from "@/components/phone/coding-questions-touch";
import { installFlashcardsTouch } from "@/components/phone/flashcards-touch";
import { installKeepKeyboard } from "@/components/phone/keep-keyboard";
import { installLongPress } from "@/components/phone/long-press";
import { PhoneViewport } from "@/components/phone/phone-viewport";
import { installWindowLock } from "@/components/phone/window-lock";
import { installPadPalm } from "@/components/phone/pad-palm";

export function PhoneRuntime() {
	useEffect(() => installLongPress(), []);
	useEffect(() => installWindowLock(), []);
	useEffect(() => installFlashcardsTouch(), []);
	useEffect(() => installPadPalm(), []);
	useEffect(() => installKeepKeyboard(), []);
	useEffect(() => installCodingQuestionsTouch(), []);
	return <><PhoneViewport /><CodingIndentRow /></>;
}
