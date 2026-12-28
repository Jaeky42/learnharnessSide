/** FORK (Antigravity): keep native resume references out of account downloads.
 * Locate the fields on the already-open file before writing a ZIP header. Never
 * load an entire message, image, or record. Only root and side-thread keys
 * matter. Other data (including mentions in prose) keeps its exact bytes. */
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";

const BLOCK = 64 * 1024;
const PRIVATE = "antigravityResume";
const MAX_KEY = PRIVATE.length * 6; // every character could be a JSON Unicode escape
type Range = { start: number; end: number };
type Scope = "record" | "sides" | "thread" | "other";
interface Frame {
	scope: Scope;
	close: string;
	key: string | undefined;
	keyStart: number;
	comma: number;
	kept: boolean;
}

/** Byte offsets use latin1 as a one-to-one view of the bytes. Only ASCII
 * syntax and short JSON keys are decoded. A string may span many blocks. */
class ResumeFields {
	readonly ranges: Range[] = [];
	private readonly stack: Frame[] = [];
	private quoted = false;
	private escaped = false;
	private key: string | undefined;
	private invalid = false;
	private openedRoot = false;
	private candidate = false;
	private tail = "";

	constructor(private readonly includeSides: boolean) {}

	scan(bytes: Buffer, offset: number): void {
		const text = bytes.toString("latin1");
		if (!this.candidate) {
			const joined = this.tail + text;
			this.candidate = joined.includes(PRIVATE) || joined.includes("\\u");
			this.tail = joined.slice(-PRIVATE.length);
		}
		const syntax = /["{}[\],:]/g;
		const special = /["\\]/g;
		const top = () => this.stack.at(-1);
		let i = 0;
		while (i < text.length && !this.invalid) {
			if (this.quoted) {
				if (this.escaped) {
					if (this.key !== undefined) this.key += text[i];
					this.escaped = false;
					i++;
					continue;
				}
				special.lastIndex = i;
				const next = special.exec(text);
				const end = next?.index ?? text.length;
				if (this.key !== undefined) this.key = this.key.length + end - i <= MAX_KEY ? this.key + text.slice(i, end) : undefined;
				if (!next) break;
				i = end + 1;
				if (next[0] === "\\") {
					this.escaped = true;
					if (this.key !== undefined) this.key += "\\";
					continue;
				}
				this.quoted = false;
				const frame = top();
				if (frame && frame.key === undefined) {
					try { frame.key = this.key === undefined ? "" : JSON.parse('"' + this.key + '"'); }
					catch { this.invalid = true; }
				}
				continue;
			}
			syntax.lastIndex = i;
			const token = syntax.exec(text);
			if (!token) break;
			i = token.index + 1;
			const at = offset + token.index;
			const frame = top();
			const ch = token[0];
			if (!frame) {
				if (this.openedRoot || ch !== "{") { this.invalid = true; break; }
				this.openedRoot = true;
			}
			if (ch === '"') {
				this.quoted = true;
				this.key = undefined;
				if (frame && frame.key === undefined) {
					frame.keyStart = at;
					this.key = "";
				}
			} else if (ch === "{" || ch === "[") {
				let scope: Scope = "other";
				if (!frame && ch === "{") scope = "record";
				if (this.includeSides && frame?.scope === "record" && frame.key === "sideChats" && ch === "[") scope = "sides";
				if (frame?.scope === "sides" && ch === "{") scope = "thread";
				if (this.stack.length >= 1024) { this.invalid = true; break; }
				this.stack.push({ scope, close: ch === "{" ? "}" : "]", key: scope === "record" || scope === "thread" ? undefined : "", keyStart: 0, comma: -1, kept: false });
			} else if (ch !== ":") {
				if (!frame || (ch !== "," && ch !== frame.close)) { this.invalid = true; break; }
				if (frame.scope === "record" || frame.scope === "thread") {
					if (frame.key === PRIVATE) {
						// Drop the preceding comma if another field survives to our
						// left, otherwise consume the following comma, if any.
						this.ranges.push({ start: frame.kept ? frame.comma : frame.keyStart, end: at + (!frame.kept && ch === "," ? 1 : 0) });
						if (this.ranges.length > 65536) { this.invalid = true; break; }
					} else frame.kept = true;
					frame.comma = at;
					frame.key = undefined;
				}
				if (ch !== ",") this.stack.pop();
			}
		}
	}

	complete(): boolean {
		return !this.candidate || (this.openedRoot && !this.invalid && !this.quoted && this.stack.length === 0);
	}
}

async function readBlock(handle: FileHandle, pos: number, size: number): Promise<Buffer> {
	const buf = Buffer.allocUnsafe(Math.min(BLOCK, size - pos));
	let n = 0;
	while (n < buf.length) {
		const { bytesRead } = await handle.read(buf, n, buf.length - n, pos + n);
		if (!bytesRead) throw new Error("Account export record changed during download");
		n += bytesRead;
	}
	return buf;
}

export async function exportRecord(handle: FileHandle, size: number, includeSides: boolean): Promise<AsyncIterable<Buffer> | null> {
	const fields = new ResumeFields(includeSides);
	// App writes replace the file atomically. Also guard against an in-place
	// edit changing bytes underneath the redaction offsets between passes.
	// The ZIP32 limit bounds the digest table to at most 2 MiB. Use one
	// immutable buffer for a small record instead of reading it twice.
	const small = size <= BLOCK ? await readBlock(handle, 0, size) : undefined;
	if (small && (small.includes(PRIVATE) || small.includes("\\u"))) {
		try { JSON.parse(small.toString("utf8")); }
		catch { return null; }
	}
	const hashes = Buffer.alloc(small ? 0 : Math.ceil(size / BLOCK) * 32);
	for (let pos = 0; pos < size; pos += BLOCK) {
		const bytes = small ?? await readBlock(handle, pos, size);
		if (!small) createHash("sha256").update(bytes).digest().copy(hashes, pos / BLOCK * 32);
		fields.scan(bytes, pos);
	}
	if (!fields.complete()) return null;
	async function* filtered() {
		let index = 0;
		for (let pos = 0; pos < size; pos += BLOCK) {
			const bytes = small ?? await readBlock(handle, pos, size);
			const fingerprint = pos / BLOCK * 32;
			if (!small && !createHash("sha256").update(bytes).digest().equals(hashes.subarray(fingerprint, fingerprint + 32))) {
				throw new Error("Account export record changed during download");
			}
			let cursor = pos;
			const end = pos + bytes.length;
			while (index < fields.ranges.length) {
				const range = fields.ranges[index]!;
				if (range.start >= end) break;
				if (cursor < range.start) yield bytes.subarray(cursor - pos, range.start - pos);
				cursor = range.end;
				if (cursor > end) break;
				index++;
			}
			if (cursor < end) yield bytes.subarray(cursor - pos);
		}
	}
	return filtered();
}
