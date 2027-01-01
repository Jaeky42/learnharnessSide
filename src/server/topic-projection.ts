// FORK (multi-session topics): apply the same redaction before model replay
// and before building a summary. Never modify the historical transcript.
import { COMPACTED_HISTORY_HEADER } from "../core/contracts/chat.ts";
import { isTopicSeedMessage, type LhMessage } from "../core/native-messages.ts";
import { safeTopicMessages } from "../core/topic-learning.ts";

// Older topic seeds could contain raw excerpts. Their earlier summaries may
// have echoed those excerpts. Only re-use summaries of the filtered history.
const FILTERED = "Current lesson (legacy topic excerpt excluded):\n";

export function topicModelHistory(messages: LhMessage[]) {
	if (!isTopicSeedMessage(messages[0] ?? {})) return { messages, summaryPrefix: "" };
	const safe = safeTopicMessages(messages);
	const legacy = safe.some((message, i) => message !== messages[i]);
	if (!legacy) return { messages: safe, summaryPrefix: "" };
	return {
		messages: safe.map(message =>
			message.role === "custom" && message.customType === "compaction" &&
				!message.content.startsWith(COMPACTED_HISTORY_HEADER + "\n\n" + FILTERED)
				? { ...message, content: COMPACTED_HISTORY_HEADER + "\n\nEarlier summary omitted." }
				: message),
		summaryPrefix: FILTERED,
	};
}
