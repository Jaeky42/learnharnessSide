import { externalCliEnv } from "../../core/auth-env.ts";

/** External agy processes use the user's Antigravity subscription login only:
 * strip both LearnHarness fill-gap injections and ambient OS Gemini/Google API keys. */
export function toAntigravityEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const env = externalCliEnv(baseEnv);
	delete env.GEMINI_API_KEY;
	delete env.GOOGLE_API_KEY;
	delete env.GOOGLE_GEMINI_API_KEY;
	delete env.GOOGLE_GEMINI_BASE_URL;
	return env;
}
