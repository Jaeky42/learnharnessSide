# Voice in a lesson: the plan

A teaching lesson can be taken as a spoken conversation. A talk control switches the lesson to a full-screen voice view: a board, live captions, the question box, mute and end. The learner's chosen model still writes the lesson; OpenAI's GPT-Live speaks it and listens. "Back to text" returns to the written lesson, which holds everything that happened.

**State:** the first plan (a session kind of its own) was approved and its Phase 0, an iPhone trial page, was built, shipped to the server's branch and tried by the owner ("the voice works"). The owner then moved voice inside the lesson (decision 3b). **This file is the plan for that, written again, and the owner approved it whole** ("Approve all, start Phase 1": the phases, the eleven smaller rules and both texts as written). Phase 1 went to the server's branch (`ab839b9`), where its first real call failed at once on the pause setting; the fix and Phase 2 followed to the server's branch (`0d4d10b`). All of it reached `side-tutor` with the 0.8.0 round's ship (`bd47a3f`, release 0.8.57; the Windows app shows no talk control). Neither phase has run against the real service yet. Phase 3 is not built. Change a decision only with the owner's approval.

## The owner's decisions

Asked one at a time. A row marked "replaced" is kept for the record; the row that replaces it is the one in force.

| # | About | Decision |
|---|---|---|
| — | The direction | "i'd want it to be like option c, where it's like a natural conversation. this would primarily be a phone feature" (of three routes: voice layered on today's lesson, a voice-first session type, a speech model as the teacher). |
| 1 | Who teaches | **"My model prepares, voice delivers."** The learner's chosen model (GPT-6.2 Astra, Sol, Fable, …) decides what is taught: the plan, each step, the questions and their correct answers. A voice model speaks it and handles the back-and-forth; what goes beyond the step is put to the learner's model. Chosen over the voice model teaching alone (the owner: "wouldn't that mean i'd have no underlying control of which model is being used to teach me?"), over the learner's model answering every turn by voice, and over a pipeline with no speech-to-speech model. |
| 2 | The voice model | OpenAI (over Gemini Live and Deepgram's Voice Agent; the owner asked "does deepgram have a voice model?"). First "OpenAI Realtime", **replaced by 2b**. |
| 2b | Which OpenAI product | **GPT-Live** (over a trial of both, and over Realtime only). Found while preparing Phase 0: two voice products on one API key, and OpenAI's docs guide developers from Realtime to GPT-Live. |
| 3 | Where it lives | A session kind of its own. **Replaced by 3b.** |
| 3b | Where it lives | **A voice view of the lesson, with its own board.** After the trial: "i think i want to have the voice mode to be within the lession"; then, of a sheet over the lesson: "can this be done to have that separate board, but it maintains continuity by being within the lesson itself?". One lesson, two views, switched at any point. The board shows the formulas, diagrams and tables of the step being spoken, taken from the lesson's own text. Chosen over a voice sheet over the lesson, over a talk button with no sheet and no board, and over keeping the separate session. The owner was told: the lesson's running text isn't visible in the voice view; a step with no formula or diagram gives the board nothing new; a first version shows all of a step's visuals together. |
| 4 | What it is for | **A full lesson on a new topic** (over a review of earlier sessions, and over both). With 3b: any teaching lesson, from its first turn or from any later point. |
| 5 | Answering a question | **Sent at once; the voice asks back when unsure.** A tap on the question box always works. The owner was told a misheard answer can be submitted and graded. Chosen over "marked, then I confirm" and over tap only. |
| 6 | The screen | **A board plus live captions** (over the board alone, and over voice only). |
| 7 | The microphone | **Always listening, and the learner can interrupt**; a mute button (over "no interrupting" and over tap to talk). Its condition, to ask again if the trial showed it misbehaving on the loudspeaker, did not arise: the trial was on the loudspeaker and interrupting worked. |
| 8 | Devices | **The server's site: phone, tablet and a computer's browser.** The Windows app has no talk control. One OpenAI key, on the server. |
| 9 | How the teacher writes while the voice view is open | **Told that voice is on; writes shorter steps** (over writing exactly as today, and over two versions of every step). The parts of a lesson taken by voice read terser in the text view. Its wording is the owner's to approve. |
| 10 | A spoken explanation | **Sent when the learner stops talking**, like a multiple-choice answer (over "when I say I'm done", the recommendation, and over the voice asking "Is that your answer?"). The owner was told a long pause to think can be taken as the end, so that a half explanation is submitted and graded. **Replaced by decision 26** after the first real calls: the words collect in the box and are sent on "submit". |
| 11 | Confidence, by voice | **Said aloud, and the app works out the level** ("i want it to function purely by voice, so you should be able to say how confident you are and it can infer what confidence level that means"). The bar moves to what was understood, on its six stops (0, 30, 50, 70, 90, 100). **It replaces the confidence half of smaller rule 6.** Phase 2. |
| 11b | A multiple-choice answer with no confidence said | **The voice asks, then sends** ("How sure are you?"); an answer said with its confidence ("B, pretty sure") is sent at once. Chosen over sending at once at the resting 50%, and over sending with no confidence. It narrows decision 5's "sent at once" to answers that carry a confidence. "I don't know" carries none, as today, and is sent at once. The voice's question is wording for the owner to approve in Phase 2. |
| 12 | "Your thinking", by voice | **What the learner says with the answer fills it;** with no reason given the field stays empty; the voice never asks for it. Chosen over the voice asking each time, and over not by voice. **It replaces the thinking half of smaller rule 6.** Phase 2. **Replaced by decision 22:** everything said with a question open goes into the box. |
| 13 | What works out what was said | **The learner's own teaching model** reads the transcript of what the learner said and works out which option, how sure (one of the bar's six stops), the reasoning, or that it was a question for the tutor and not an answer. Clear cases (a letter, an ordinal, a percentage) are recognised at once by fixed rules. Chosen over OpenAI's Decisions on the same key (the recommendation: faster, known only from the code library) and over fixed rules only. The owner was told it is slower: 2 to 5 seconds between speaking and the answer being sent, more on a thinking model, on that model's tokens. Phase 2. **The "own teaching model" half is replaced by decision 28:** a fast OpenAI model listens first and the teaching model is its backup. |
| 14 | When Phase 2 is built | **With the pause fix, as one change** ("can you just build phase 2 into this change"), after the first real call failed at once on the pause setting and the owner held the fix's push back ("Not yet"). So Phase 2 is built before Phase 1 has run against the real service, and voice in a lesson stays broken on the server until both go. |
| 15 | The question note, now that answers are spoken | In the note that hands the voice a question, "The learner answers on the screen." becomes **"The learner answers aloud or on the screen. Don't react to their answer; you will be told the result."** (over "The learner answers aloud or on the screen." alone, and over removing the sentence). The rest of that approved note is unchanged. |
| 16 | A spoken confidence exactly between two stops | **The higher stop:** "80 percent" is 90, "40 percent" is 50 (over the lower stop, the recommendation, which never records the learner as surer than they said). |
| 17 | A spoken answer that can't be worked out, again and again | **The voice keeps asking** the learner to say it again (the Phase 2 ask-back), for as long as it can't be worked out. The owner declined a note that would, after the same failure twice on one question, send the learner to the screen once ("Answers can't be taken by voice right now. Tell the learner in a sentence to answer on the screen."): "Keep asking instead". Built in the fix round and taken out again. **Replaced by decision 22b** after a real call, where every thinking pause made the voice ask again ("the model kept interrupting me while i was thinking"). |
| 18 | The voice and model picker's words (Phase 3) | The tooltip **"Voice and model"** and the menu headings **"Voice"** and **"Model"**, approved, and the picker ships with the answer fix ("Yes, with those words"). The owner was told a choice made during a call ends that call and starts a new one, and that the picker had not been looked at in a browser. |
| 19 | A letter said with the option's own words | **It selects the answer:** "also no, saying both the letter and the phrase should still select the answer. it being one or the other is unacceptable, it's supposed to be like a conversation". It replaces a limit kept in the answer fix (such an utterance was dropped as the voice's own echo of its reading). The owner was told the limit had guarded against an echo answering for the learner, and that the trial page, with no echo guard, never mis-triggered on the loudspeaker. |
| 20 | Voice cost (Phase 3) | **"show the voice cost within the speaking window":** the current call's time and cost are shown live in the voice view. Read as: shown there, for the call under way, with nothing stored (of three offered: stored with the lesson so the meter includes it on every device, the recommendation; shown during the call only; left out). The lesson's meter does not include voice minutes. The interpreter's token use, which fits the meter as it is, is added to it the way a Tutor answer's is. |
| 21 | Noise in a public place | **A "Don't interrupt" mode, as a toggle:** "interruptions might be a problem if you're in a public place", then "can you have the non interruption mode be a toggle, and have it only interrupt when you say specific word or phrases". While it is on, the voice keeps talking through noise and other voices; only a stop phrase interrupts it; anything else heard while the voice has more to say is discarded by the app; the learner answers when the voice has finished. The owner was told the discarding is certain and the voice keeping on depends on it following an instruction (the stricter fallback is the microphone closed while it speaks), that cutting in with an answer mid-reading is given up while it is on, and that speech heard once the voice has finished can still be taken as the learner's. |
| 21b | The stop phrases | **A short fixed list:** "stop", "wait", "hold on", "pause", "one moment", "excuse me" (over a name first, as in "Tutor, stop", and over a phrase the learner types). |
| 21c | Its name | **"Don't interrupt"** (over "Public place" and "Stop words only"). |
| 21d | Where | **Its own button beside Mute** in the voice view's bottom row (over a switch in the voice and model menu, the recommendation). Off to start, kept per device. |
| 21e | The plan and what the voice is told | Approved ("Approve, build it"). On: "From now on, keep speaking through background noise and other people's voices. Do not stop or react when you hear speech while you are talking, unless the learner says one of these: "stop", "wait", "hold on", "pause", "one moment", "excuse me". When you hear one of them, stop at once and listen." Off: "From now on, stop and listen whenever the learner speaks, as before." After a stop phrase the app waits for the learner; when what they said has been dealt with, or after 10 seconds of silence, the lesson carries on where it was. |
| 22 | Thinking aloud with a question open | "i think if a question pops up, and im not asking it a question that pops up a side tutor instance, it should put all of my spoken words into that box". **Everything the learner says with a question open goes into "Your thinking"**, word for word, except a bare answer, a confidence, "submit", a stop phrase and a question for the tutor. From the owner's report of a real call ("the model kept interrupting me while i was thinking (and my thinking wasn't getting put into the thinking box"). **It replaces decision 12.** |
| 22b | When the voice may speak while the learner thinks | **Only on a failed answer:** the learner's own model sorts each utterance into thinking, an answer or a question for the tutor; thinking is silent; only when the learner clearly tried to answer and the option can't be told does the voice ask, once; when the model fails, the words count as thinking (over "never, until an answer is heard", and over keeping the ask-back). **It replaces decision 17.** |
| 23 | The voice's own reactions to thinking aloud | The service has no setting for it (no turn-detection or manual-response control in its types; muting its input also stops the transcript). **Told to stay silent now, a harder fix if needed:** the app's own prompts go, the question note tells the voice to stay silent while the learner thinks, and if it still talks over the learner on the next call, the voice's input is closed while a question is open and the learner's words are transcribed by Deepgram (over that harder fix at once, and over the instruction only). |
| 24 | What sends an answer selected by voice | "the voice model is unable to actually submit it. also, the voice model is unable to actually change the confidence slider, which it should be able to do". **The confidence, or "submit":** the voice asks how sure, and the reply moves the bar and sends, however many tries it takes; "submit" sends at any time with the bar where it is; a confidence said at any time moves the bar (over "only when you say submit"). Decision 11b stands; the dead end after two unclear replies is removed. |
| 25 | How sure, in words, when the model fails | **A fixed table as the safety net**, used only when the learner's model can't be reached or returns nothing: 100 "certain", "positive", "definitely", "absolutely", "completely sure", "no doubt"; 90 "very sure", "very confident", "really sure", "almost certain", "quite confident"; 70 "pretty sure", "fairly sure", "quite sure", "fairly confident", "I think so", "probably"; 50 "fifty fifty", "not sure", "unsure", "maybe", "could be either", "on the fence"; 30 "not very sure", "not really sure", "doubtful", "a guess", "just guessing", "I doubt it"; 0 "no idea", "total guess", "wild guess", "not sure at all" (over the model only). Decision 13 stands: the model decides whenever it answers. |
| 26 | A question answered in the learner's own words | **The words collect in "Your answer" and are sent on "submit"** or a tap; nothing is sent on silence (over keeping the 2 seconds, and over a longer silence sending). **It replaces decision 10.** |
| 27 | The plan and its words | Approved ("Approve, build it"). The submit phrases, at the end of what is said: "submit", "submit it", "submit that", "submit my answer", "send it", "send that", "send my answer", "that's my answer", "final answer", "I'm done". The changed notes to the voice, the two new kinds in the interpreter's prompt ("thinking", "submit"; "unclear" narrowed to a failed answer) and the retry note after an empty reply are quoted in `docs/fork/voice.md`. With them: a plain answer is still taken after 1 second and anything else after 2; a question for the tutor the voice doesn't hand over is asked by the app; an empty reply from the model is asked once more and the model list is not refreshed per utterance; an answer that didn't leave is tried again; "Don't interrupt" keeps a confidence or "submit" said in the voice's last second. |
| 28 | Which model works out what was said | "it should be able to be used fully functional through voice and be able to recognize different wording without failing. as if you were talking to an actual human". **A fast OpenAI model first, the learner's teaching model as the backup**, then the phrase tables (over both asked at once with the first answer taken, and over the teaching model alone with one more fixed rule). The teaching model still teaches; this is only who listens. The owner was told the fixed rules are the instant shortcut for the plainest forms, that any other wording is a model's job, and that the teaching model takes 2 to 5 seconds and is suspected of failing on the server. **It replaces the "own teaching model" half of decision 13;** the fixed rules of decision 13 stand. |
| 28b | Which fast model | **GPT-6 Luna** (`gpt-6-luna`, thinking off, on the server's OpenAI API key, the one the voice already needs), asked for by the owner ("is there no cheap gpt 6 model that could do it?") and chosen over GPT-6.1 Terra, over Luna then Terra then the teaching model, and over GPT-5.4 mini, the first proposal. The owner was told its price is the model library's (0.10 and 0.50 dollars per million tokens, about 140 sentences a cent), not checked against OpenAI, and that whether the key may use it is not known: a refusal falls to the backup. |
| 28c | The plan | Approved ("Approve, push when verified"): a 6-second limit for the fast model; the backup only when it errors, times out, returns nothing or returns something unreadable (its own "unclear" is an answer); each call on the meter at its own model's price; no wording changes. The push to the server's branch was approved in advance for a build that passes independent verification. |
| 29 | Who decides that words are a question for the tutor | From the owner's screenshot of the hidden readout on a real call: GPT-6 Luna answered in about a second, but the two real attempts to answer never reached it, because the voice raised a delegation and the page gave the words to the Tutor ("if i phrased it in any other way then she'd just say that she can't select it for me"). **With a question open, the listener reads every sentence first and only a reading of "question" goes to the Tutor;** the voice's delegation takes no words and is closed silently otherwise. With no question open, a delegation takes the words as before. Approved with its two texts ("Approve, push when verified"): the silent note that closes a mistaken hand-over, "That was not a question to look up. It was the learner's answer, or their thinking about the open question, and the app has taken it. Say nothing about it and wait.", and one sentence added to the question note after "…or when they ask you something directly.": "Anything they say about this question, in any wording, including that they don't know or aren't sure, is their answer or their thinking: never hand it over, and never tell them what you can or can't do with it." The push to the server's branch was approved in advance for a build that passes independent verification. |

**Paying:** an OpenAI API key, billed by the minute. The app's ChatGPT sign-in can't be used: it hands out a token only for a model in the account's catalog, and the owner's check on the real server showed that catalog lists no voice model ("it said none"). OpenRouter was asked about and no sign of GPT-Live there was found.

## What is known about GPT-Live

Read from the type definitions of OpenAI's own Node library (`openai` 7.65.0, `resources/live/`); OpenAI's documentation site could not be opened from the development sandbox. **What the owner's trial confirmed on the live service is marked (tried).**

- **Models:** `gpt-live-1`, `gpt-live-1.1`. 23 built-in voices, default `marin`; the voice and the instructions can't change after a session starts.
- **Connecting (tried):** the browser makes a WebRTC offer; the app's server posts it to `POST /v1/live/sessions` with the API key and hands the answer back. No client secret: the key never leaves the server. Events travel on a data channel the browser creates, named `oai-events`. `POST /v1/live/sessions/<id>/hangup` ends a session (documented for phone calls; the page also sends `session.close`).
- **Full duplex (tried):** the model listens while it speaks; interrupting works, on the loudspeaker too. There is no turn-detection setting and no "speech started" event. The words of both sides arrive as `session.input_transcript.delta` and `session.output_transcript.delta`.
- **The app drives what is said (tried):** `session.commentary.append` gives the model up to 500 tokens to say in its own words. It spoke first after such an append, and "stuck to the script". `session.thinking.append` adds silent context; `session.instructions.append` adds instructions.
- **Delegation:** when the model wants help it sends `session.delegation.created` (an id, not the question's text; the app reads the transcript) and the app answers with commentary bound to that id. **With this mode (`client`) the model has no function tools**, so the app decides when a question shows and works out what was answered.
- **Pausing:** with `idle_timeout_s` and a speech wake policy, inference pauses after silence and wakes on speech (`session.paused`, `session.resumed`).
- **Cost:** 0.05 dollars a minute active, 0.02 paused, billed by the second, with 15 seconds charged at each session's start; reported by the session (`session.usage.updated`).
- **Limits read:** 16,384 tokens of instructions; 500 tokens per appended commentary. A maximum session length was not found.

## Phase 0, as built and as tried

- **Built:** a trial page (`/voice-trial`, server mode only, reached from a link at the foot of Settings → Cloud) with a short scripted conversation: an explanation, one multiple-choice question answered by voice or tap, captions, mute, a readout of what the phone reports. Code: `src/core/voice/live.ts`, `src/server/voice-trial.ts`, `app/api/voice-trial/`, `app/voice-trial/page.tsx`, `components/voice/live-call.ts`, `components/voice/voice-trial.tsx`; tests `tests/voice-*.test.ts(x)`. Reviewed (an independent test run, a security review, a browser run at iPhone size) and shipped to the server's branch (`docs/fork/history/ship-log.md`).
- **The owner's trial, on the iPhone's loudspeaker, in the home-screen app:**
  - "the voice works"; "it spoke first and stuck to the script";
  - "i was able to interrupt and it would listen";
  - "both a and sayingthe asnwer worked" (the letter, and the option's own words);
  - "replies were quick";
  - leaving the app: "i heard the voice keep playing but my mic stopped. when i reopened it, my mic worked seamlessly";
  - "theyre speaking different languages": with some voices the tutor spoke another language. The trial's instructions name no language. A third-party write-up says several newer voices carry a regional style; OpenAI's own page was not read. The owner was told to use `marin` or `cedar`.
- **Not reported:** which model was used, how a wrong answer and "I don't know" went, a delegation, the pause after silence, what a minute cost.
- **The trial page is removed** when the voice view ships (Phase 3); until then it stays as it is.

## How it works

```
 the lesson screen (one lesson, two views)
 ┌───────────────────────────┐   talk    ┌───────────────────────────┐
 │ text view (as today)      │ ────────► │ voice view                │
 │  the teacher's text       │ ◄──────── │  board · captions         │
 │  the question box         │   text    │  the question box         │
 └───────────────────────────┘           │  mute · end               │
              ▲                           └─────────┬─────────────────┘
              │ the same messages,                  │ a call: sound both ways,
              │ answers and Tutor                   │ events on a data channel
              │ conversations                       ▼
 the app's server: the teacher, on the        OpenAI GPT-Live
 learner's model, exactly as today            (speaks and listens)
```

- **The lesson is an ordinary lesson.** The prober and the teacher run as today. Nothing new is stored: the teacher's messages, the learner's answers and messages, and upstream's side conversations for what is asked aloud. The sync protocol stays 3 and the chat format 2. The voice's own spoken words are not stored; the captions are live only.
- **The teacher's step is spoken as it is written.** As the teacher's message streams in, the page hands its prose to the voice a paragraph at a time (commentary, at most 500 tokens each). Formulas, diagrams, tables and code are left out of what is handed over and shown on the board; the voice is told something is on the board.
- **A question** opens in the real question box, inside the voice view, and the voice is handed its text and options to read.
- **An answer** (decisions 5 and 10) goes through the lesson's own answer path, the one a tap uses. The voice is handed the result to say: for multiple choice the verdict and the teacher's explanation, graded in the page as today; for an explanation, the teacher's committed answer. It never has the answer while the question is open.
- **The wait for the next step** is covered by that result being spoken while the teacher's next turn runs; when the step still isn't there, the voice is told to say so in a few words.
- **What the learner says outside a question:**
  - with no question open and the lesson waiting for the learner, it is the learner's message to the teacher, sent when they stop talking;
  - "go over that again" about the step being spoken: the voice does it by itself, from what it was handed;
  - anything beyond the step: the voice hands it over (a delegation), the page asks upstream's side-question route with the learner's words, and hands the answer back to be spoken. The teacher receives the exchange with its next turn, as it does for the Tutor.
- **The teacher is told voice is on** (decision 9) by a note added to that one request and never stored, the way the empty-reply nudge is added (`src/agent/empty-reply-guard.ts`). Not a change of the system prompt, so the prompt cache and the segments in Settings are untouched.
- **Leaving the app:** the trial showed the voice playing on while the microphone was cut. The page mutes the voice and tells the model the learner is away, hands over nothing more while hidden, and on return tells it to pick up with a short recap.

## The phases

Each phase ends with tests, typecheck and lint, a browser run in server mode at phone size with a scripted stand-in for the call, a commit, and a list of what to try on the iPhone. **A push to the server's branch now updates the owner's server within minutes, and needs the owner's approval each time.**

### Phase 1: the lesson speaks

- A talk control in a teaching lesson, on the server's site only; the voice view (board, captions, the question box, mute, end, back to text).
- The call for a real lesson: `POST /api/chats/<id>/voice/session` and `…/hangup` (refused on a session another device holds, by the existing rule for writes under `/api/chats/<id>`; opening the view moves the session here first), with the voice's instructions and the lesson's language.
- The teacher's steps spoken as they stream; the board filled from the step's own blocks (a new pure splitter of a message into prose and visual blocks); questions shown and read aloud; **answers by tap** in this phase.
- Leaving and returning; the pause after silence; ending the call when the view is closed; the server's own limit on a forgotten call.
- **To try:** open a lesson, tap talk, listen to a step, look at the board, answer by tap, go back to the text and find it all there.

### Phase 2: answering and asking by voice

- Answers by voice: a letter, an ordinal or the option's words; several options for a multi-select; "I don't know"; a spoken explanation; the free answer of a question that allows one. Unsure means the voice asks back (decision 5).
- Confidence by voice (decisions 11 and 11b): what the learner says about how sure they are is turned into one of the bar's six stops and shown on the bar; a multiple-choice answer said without one makes the voice ask before the answer is sent. A reason said with the answer goes into "Your thinking" (decision 12). How the level is worked out from free wording (the page reads the transcript; the voice model has no tools in this mode) is for Phase 2's own plan.
- Speech with no question open becomes the learner's message; a delegation becomes a side question to the learner's model.
- The teacher's voice note (decision 9), with the wording the owner approved.
- The bridge while the teacher prepares the next step.
- **To try:** a whole stretch of a lesson without touching the phone.

### Phase 3: around it, and the ship

- The voice and the GPT-Live version as per-device settings in the voice view; the minutes used and their cost shown there and added to the session's meter.
- The trial page, its routes and its link removed.
- The docs: a topic file `docs/fork/voice.md` loaded through `CLAUDE.md`, the map, `status.md`, the list of upstream files edited.
- An independent review of the session route and the key handling (not built); then both branches with the owner's approval, the server first (the Windows app gets no visible change). **The branches part is done for the code:** it went to both release branches with the 0.8.0 round's ship (`docs/fork/history/ship-log.md`).

## Phase 1, as built

Commits `220d630` to `ab839b9`, first on the server's branch only, and on `side-tutor` since the 0.8.0 round's ship (`docs/fork/history/ship-log.md`). **Its on-screen words (`src/core/voice/screens.ts`) and the wording handed to the voice during a call (`src/core/voice/handover.ts`) are approved by the owner** ("i approve them", after a review page with screenshots and both lists; the owner first asked what Carry on does). Change a word in either file only with the owner's approval. The voice's instructions are the approved text, pinned word for word by a test.

- **The talk control** (`components/voice/voice-talk.tsx`): an icon in the lesson's top bar beside Notes, on the server's site, in a teaching lesson. It reads the server-mode marker itself, so the lesson screen reads nothing new and renders as before in the desktop app.
- **The voice view** (`components/voice/voice-view.tsx`): a full-screen layer over the lesson: a status line and Back to text; the board (`voice-board.tsx`); the real question box (`QuestionDock`); captions; Mute and End (and Carry on while paused). It is a modal interaction layer, and the lesson under it is inert, so the lesson's shortcuts (F2, find, dictation, the Drawing Pad, the notes drawer) do nothing while it is open. Back to text and End both end the call.
- **The call** (`components/voice/lesson-call.ts`, on Phase 0's engine `live-call.ts`): `POST /api/chats/<id>/voice/session`, `…/alive` (a keep-alive every 60 seconds) and `…/hangup` (`src/server/voice-lesson.ts`). Server mode only; a teaching session only; the session's configuration is built from the server's constants alone (the approved instructions, the trial's default model, the voice `marin`, a pause after 60 seconds of silence that speech wakes, the most the service takes). The key never reaches the browser and nothing is logged.
- **What is spoken** (`src/core/voice/speak.ts`, pure): the splitter (`src/core/voice/blocks.ts`) cuts the teacher's message, as it streams, into prose blocks and visual blocks. Each prose block is handed to the voice once, in order, at most 500 estimated tokens a piece; visual blocks go to the board, and the voice is told what the board now shows. A pacer hands over one piece at a time: the next goes once the voice has spoken and both sides have been quiet for 1.2 seconds, or after 15 seconds with no words.
- **A question** opens in the question box and the voice is handed its text and options, never its answer. A tap answers through the lesson's own path; the voice is then handed the result (for multiple choice the verdict and the teacher's explanation, as the page grades it; for a written answer only that it was sent).
- **Leaving the app:** the voice's sound is muted, the model is told silently that the learner is away, and nothing more is handed over; on return it is told to recap in a sentence and carry on. Closing the tab ends the call.
- **Nothing is stored or synced.** No browser storage, no new field in the chat record, no sync change.

### Rulings made while building (for the owner to review)

1. **A keep-alive route.** The server ends a call whose page has sent no keep-alive for 10 minutes, and the page ends its call when the keep-alive is refused (the server restarted, or the session moved to another device).
2. **One call per lesson:** a new call for a lesson hangs up the old one (a reload, a second tab). At most 8 lesson calls at once on a copy.
3. **Opening the view:** everything already complete in the lesson counts as said; the voice gets the latest step as silent context and says where the lesson stands. A paragraph still being written is spoken once it completes.
4. **A step** runs from one learner input to the next. A new step with no visuals clears the board.
5. **The pacer's numbers** (1.2 seconds of quiet; 15 seconds).
6. **"The next part is being prepared" is said once,** after a result, when the teacher is still writing after 6 seconds of quiet (a small piece of Phase 2's bridge).
7. **Letters:** a multi-select question shows no letters on screen; the voice still reads A, B, C by position.
8. **A check that waits behind Open** in the text view is shown open in the voice view; the text view's own fold state is unchanged.
9. **Esc does nothing** in the voice view. Its meaning is the owner's to decide.
10. **Hang-up is not a session write:** `…/voice/hangup` is left out of the held-session rule (`sessionWritePath`), so a call can be ended after its lesson moved to another device; starting a call and the keep-alive are still refused there.
11. **With a question open the board is as tall as its visuals** (at most a third of the view) and the question box takes the rest; the captions shrink to two lines.
12. **A moved lesson's call ends with "The call dropped."** (the trial's sentence).

### Checked, and not

- **Checked:** the new tests (`tests/voice-blocks`, `voice-board`, `voice-speak`, `voice-lesson-route`, `voice-lesson-call`, `voice-view-ui`) and the neighbouring suites; an independent verifier's run (typecheck and lint clean; every test file but the known sandbox failures passing; the prefix property of the splitter on 344 prefixes; no path that hands the voice an open question's answer); a read-only security review (pass with fixes, all applied: a failed call closes its session, hang-up after a move, a hang-up when the tab closes, a second holder check after OpenAI answers, a bounded body read); a browser run at iPhone size, at 375 × 667 and at 1280 × 800 with a scripted stand-in for the call and for the teacher.
- **Known limits:** a call created at OpenAI whose answer can't be read is one this server can't hang up; nothing hangs calls up when the server stops; the trial page's calls are capped apart from lesson calls; a multi-commentary queue, a commentary waking a paused call and silent context not cutting speech are assumptions about GPT-Live.
- **Not checked:** the real voice service, a real iPhone or microphone, the real server's voice routes from a browser, the two server timers in real time.
- **The first real call failed at once** (the owner's iPhone, right after the ship): "The call failed." with OpenAI's own reason, `session.idle_timeout_s` above its maximum of 60. The plan's 3 minutes had only ever met the stand-in. Fixed by setting 60; nothing else of the session's settings differs from the trial page's, which the service took.

## Phase 2, as built

Commits `153802c` (the pause fix) to `0d4d10b`, first on the server's branch only, and on `side-tutor` since the 0.8.0 round's ship (`docs/fork/history/ship-log.md`). **Its wording is approved by the owner** ("Approve both": six new notes to the voice in `src/core/voice/handover.ts`, and the interpreter's prompt in `src/core/voice/interpret.ts`), as are decisions 15 and 16.

- **Hearing** (`src/core/voice/hear.ts`, pure): the learner's words arrive as transcript fragments; an utterance ends after 1 second with no new fragment for a single-choice answer, 2 seconds for a multi-select, a written answer or a message (rule 7).
- **Not the voice's own echo:** the call keeps what the voice said in the last 15 seconds; an utterance of three words or more whose neighbouring word pairs mostly appear there is dropped, in every mode. With no question open, a message waits until the voice has been quiet for a second and is dropped after 10 seconds.
- **Fixed rules first** (decision 13), only when the whole utterance is one of the clear forms: a letter alone or after "option", "answer" or "letter" (other letters than A and I also after "it's", "I'd say", "go with"); an ordinal, "2", "number two", "the last one"; an option's own words; "I don't know"; optionally a confidence with "percent" after it; a few fillers and hedges around it. Anything with "or", a question mark, a sign before a number or leftover words goes to the model.
- **The interpreter** (`POST /api/chats/<id>/voice/interpret`, `src/server/voice-interpret.ts`): one call on the session's own conversation model, with no tools, at the lowest thinking level the model allows, an output cap (400 tokens, 4,000 where the model must think) and a 20-second limit. The server reads the open question from the record (its words and options, never its answer or explanation), requires a live lesson call for the chat and the open question's own id, and checks the model's reply strictly: anything that doesn't fit is "unclear". Nothing is logged.
- **Answers** (`components/voice/voice-ear.ts`): the option is marked in the question box, the bar moves, a stated reason is written into "Your thinking", and the answer goes through the box's own Submit path (a small handle on `QuestionDock`). A multiple-choice answer with no confidence is marked and not sent; the voice asks how sure, once more if that isn't understood, then points to the bar and leaves the answer for a tap (decision 11b). "I don't know" is sent at once. A tap always works and wins; one answer per question.
- **Outside an answer:** with no question open, a message goes to the teacher through the lesson's own send. A delegation takes the learner's latest unused utterance (it waits up to 4 seconds for one), asks upstream's side-question route for the step on screen (`components/voice/voice-side.ts`), and hands the answer back bound to the delegation's id; an utterance is used once only.
- **The teacher's note** (decision 9; `src/agent/voice-note.ts`): every request the page sends while the voice view is open carries a flag (`voice: true` on the turn's input); in server mode, in a teaching session, the teacher agent's first model request of that turn gets the approved note as a trailing message. It is never stored, synced or shown, and the flag does nothing anywhere else.
- **After the call ends** nothing in flight or scheduled submits or sends; requests are aborted.

### Rulings made while building (for the owner to review)

Shown to the owner on the Phase 2 review page and approved with it ("the nine things decided while building"), not one by one.

1. The settle times (1 second; 2 seconds), and 15 seconds for how far back a delegation looks for its words.
2. The fixed rules are strict on purpose; anything doubtful goes to the model, which is slower.
3. A bare number after "how sure?" counts by rule only from 20 up or with "percent".
4. Not understood twice when asked how sure: the answer waits for a tap.
5. A bar the learner moves while the voice is asking is the value sent.
6. The teacher's note goes to the teacher agent only (not the prober, never practice), on the first request of a turn.
7. A message waits for the voice to be quiet and is dropped after 10 seconds.
8. A side answer is spoken as prose; its formulas are left out (the full answer is in the Tutor window).
9. The interpreter's token use is counted nowhere yet (Phase 3's meter).

### Checked, and not

- **Checked:** the builder's tests; a first independent verification that **failed** on a wrong answer sent from "a hundred percent" and on words sent twice; a security review (pass with fixes: an echo could loop as messages to the teacher, double sends, sends after the call ended, a request with no limit); the fix round; a second independent verification that passed (about 330 utterances against the rules, the five earlier failures, the echo guard, every confidence from 0 to 100, the whole suite but the known sandbox failures); a last tightening of the rules it asked for ("b or c", a cut-off "it's a", leftover words), after which the voice tests (357), the neighbouring suites, typecheck and lint were run again, the whole suite not.
- **Known limits:** an echo of one or two words isn't told from the learner; with no question open it can reach the teacher as a message once the voice is quiet. A message held for more than 10 seconds while the voice talks is dropped without a word. The interpreter adds 2 to 5 seconds to anything the rules don't take. The note to the teacher is a trailing message after a tool result, which Anthropic's and OpenAI's own APIs take; other compatible endpoints were not tried.
- **Not checked:** the real voice service (for Phase 1 either: its first real call failed on the pause setting), a real model behind the interpreter, real echo on a loudspeaker, a real iPhone.

## After the first real calls: thinking aloud and sending by voice, as built

Commit `0bc4a51`. **On the server's branch; not tried on the real service.** The owner's decisions are rows 22 to 27 of the table above (they replace rows 10, 12 and 17); the plan and its wording were approved ("Approve, build it"). The detail of how it works now is in `docs/fork/voice.md`, "Hearing the learner".

What was built, in short:

- **The settle rule changed.** An utterance ends after 2 seconds of quiet, or after 1 second when the fixed rules take it whole (a plain answer, a confidence for a marked answer, a whole "submit"). A pause to think is no longer an end.
- **Thinking aloud goes into the question's box** ("Your thinking", or "Your answer" for a question answered in words), word for word, before any model call, through new calls on the question box's handle (`hasAnswer`, `appendSpoken`, `removeSpoken`). The words come out again when the learner's model reads the utterance as a question for the tutor, words to the voice, "submit" or a bare answer.
- **The voice stays silent while the learner thinks.** The question note now says so; the app's own prompts for thinking are gone. It speaks only to ask how sure, to ask which option when the learner tried to answer and it can't be told, and for the tutor's answer.
- **A spoken confidence or "submit" sends an answer.** A confidence said at any time moves the bar and sends, however many tries it takes (the dead end is gone); "submit" (ten phrases, at the end of what is said) sends with the bar where it is. A question answered in words is sent only by "submit" or a tap.
- **The interpreter sorts thinking and "submit"** (two new kinds, "unclear" narrowed), asks once more after a reply with no text, and no longer refreshes a subscription's model list per utterance. Safety nets for when the model fails: `looseConfidence` (the approved phrase table) and `looseChoice`.
- **A question for the tutor the voice doesn't hand over** is asked by the page itself (`askTutor`), in the same queue.
- **A send that didn't leave is sent again:** watched for 3 seconds, retried for 10.
- **"Don't interrupt" keeps a confidence or "submit" said in the voice's tail** (400 ms without a transcript word, nothing queued, spoken within the last second).
- **What the service offers, for the record:** no turn-detection, manual-response, listen-only or cancel-speech control; `session.update` changes only delegation and triggers; `session.input_audio.mute` sends the model silence, so the transcript stops too. This is why decision 23 starts with an instruction to the voice.

### Rulings made while building (for the owner to review)

1. Spoken words go into the box after one space (none when the field is empty or ends in whitespace).
2. An answer tapped by hand can be sent by a spoken confidence (a fixed rule) or by "submit"; the interpreter stays in `answer` mode for it.
3. Changing the answer while a confidence is awaited does not ask how sure a second time.
4. When the model fails and `looseChoice` finds a choice, the words stay in the box (a reason may have been cut off after "because"). A confidence read by the phrase table (`looseConfidence`) is one of its phrases whole, a bare confidence, and comes out of the box.
5. An `answer` reading with nothing in it counts as unclear; a reading with only a confidence and nothing marked gets the ask-back.
6. For a question answered in words only a whole "submit" ends the utterance at 1 second; "…, submit" waits the full 2 seconds. On a multi-select question with a confidence awaited, the 1-second look checks only a confidence or "submit".
7. The voice's tail: no transcript word for 400 ms, nothing queued, and spoken within the last second.
8. After the 10-second retry window the answer stays marked and the ear keeps listening; "submit" or a confidence starts a new window.
9. Words spoken while a send is being confirmed (up to 10 seconds) are ignored and don't go into the box.
10. A delegation that claims words takes them out of the box; the page's own Tutor answer goes out ahead of held pieces.
11. The interpreter's retry lives in the route; a retry that comes back unclear is logged as a first reply would be, after the "asked again" line; `empty_reply` comes only after two empty replies.

### Known limits

- Transcript deltas don't match the audio exactly, so the tail is approximate.
- A second send is possible if a slow delivery still shows the question after 3 seconds; the lesson's own runner and its current-question check guard most cases.
- Each utterance with a question open that the rules don't take is one model call on the learner's tokens, and adds a row to the meter's list of turns.
- On an API key a reasoning model's 4,000-token cap could leave no text (not changed).
- The teacher's turn and the Tutor still refresh the ChatGPT model list on every request, and a refresh that changes it cancels ChatGPT requests in flight, the interpreter's included. This is upstream's behaviour and is not changed.
- Refusals in the lesson's own submission path (the lesson busy, compaction, the runner in use, the question changed, a plugin interceptor, the voice and model menu open) can leave a "sent" answer unsent; that is why a sent answer is watched for 3 seconds.
- Whether the voice obeys "stay silent" is untried on the real service. The harder fix the owner was told about (the voice's input closed while a question is open, the learner transcribed by Deepgram) is not built.

### Checked, and not

- **Checked by the builders:** `tests/voice-ear.test.ts` 65 pass, `voice-view-ui` 27, `voice-lesson-call` 22, `voice-side` 3, `voice-hear` 180, `voice-interpret-route` 26, `voice-interpret-providers` 11; the other voice test files and `sign-out-storage` passing; typecheck clean; lint 0 errors.
- **Independent verification (a test-verifier that wrote none of the code): pass.** A real browser at 390 x 844 with touch, `next dev` in server mode, a scripted stand-in for the voice's data channel, and the interpreter, the side question, the answer route and the voice routes stubbed. Run: three thinking utterances then "B" then "ninety percent" (the three in the box, no note to the voice until the how-sure ask, sent once at 90); the same with the model failing and "pretty sure" (sent at 70 by the table); an `unclear` reading (exactly one ask-back); two unreadable confidence replies, 5 seconds of silence, then "ninety percent" (sent), and the same ending in "submit"; "B" then "submit" (sent at the resting 50); "make it 90 percent"; an answer with a reason (the sentence stays, B marked); a question for the tutor with no delegation (a side question 4.4 seconds after the reading, the words out of the box) and with one (exactly one side question); a question answered in words (three utterances collected, nothing sent after 6 seconds, "..., submit" sent once, "submit" on an empty box nothing); the settle times (1,003 ms and 2,028 ms); "Don't interrupt" with a confidence 600 ms after the voice's last word (sent) and during its words (discarded); a 6-second answer route (one request, no duplicate); a tap, an answer and confidence in one breath, typed text then speech, and the voice's own echo kept out of the box. Typecheck clean, lint 0 errors, every voice test file passing, and the full `npm test` without `tests/safe-fetch.test.ts` (a known hang): 7,993 of 8,002 pass, the 4 failures all on the known list in `development.md`.
- **Found by it:** a confidence read by the phrase table stayed in the box ("... rules out A pretty sure"); fixed (ruling 4) and pinned in `tests/voice-ear.test.ts`. And a risk: with an answer route that answers without saving the answer, the same answer was posted 4 times in 10 seconds before the on-screen note; the real server was not run for it; read from the code, it refuses an answer when no question is pending (the 400 in `handleChatInput`, `src/server/chat-handler.ts`), so a second post of an answer the server did save changes nothing.
- **Not checked:** the real voice service (the voice staying silent, the learner's words landing in the box, "submit" and a spoken confidence sending), a real model behind the interpreter's new kinds and retry, the settle times with real speech, a real iPhone.

## A fast listener, as built

Commit `99258b8`, with the review's fixes after it. **On the server's branch; not tried on the real service.** The owner's decisions are rows 28, 28b and 28c of the table above (28 replaces the "own teaching model" half of row 13); the plan was approved ("Approve, push when verified"). The detail of how it works now is in `docs/fork/voice.md`, "Hearing the learner".

What was built, in short:

- **The interpreter asks a fast listener first.** It is `gpt-6-luna` (`VOICE_LISTENER_MODEL`) on the API-key provider `openai`, with the server's OpenAI API key read as the voice routes read it; never the ChatGPT sign-in. Thinking off is sent as `"reasoning": {"effort": "none"}`, with `"max_output_tokens": 400` and `"store": false`; the prompt is the approved one, unchanged. It gets 6 seconds (`VOICE_LISTENER_TIMEOUT_MS`).
- **The session's teaching model is the backup,** asked only when the fast listener errors, times out, returns no text or returns text that can't be read as a fitting reading. A reading that parses and fits, `unclear` included, is final. One overall limit of 20 seconds covers both calls; a newer utterance, the page going away or the question changing stop everything and start no backup.
- **No fast listener** (the old behaviour exactly) when the key is missing, empty or blank, when the model can't be resolved, or when the session's own model is `openai:gpt-6-luna` (one call).
- **Each call that reached a model is its own entry on the meter,** priced as the model that made it.
- **The log:** a failed fast listener writes one line naming it and the backup (`…; asking <provider:model>`); its own `unclear` logs under its name; a usable answer logs nothing.
- **The model's role is only to interpret:** it is given the open question's words and options and the one utterance, returns one reading, and never teaches, grades or speaks.

### Rulings made while building (for the owner to review)

1. When the backup can't run (no model or no key for the session), its code (`no_model`, `no_key`) is the answer, after the fast listener's log line.
2. A fast listener that ignores its abort is raced against it, so it can't hold the route past 6 seconds.

### Known limits

- Nothing has run against the real OpenAI service: whether the owner's key may use `gpt-6-luna`, how fast it answers, whether it follows the JSON shape.
- The price (0.10 and 0.50 dollars per million tokens) is the model library's, not checked against OpenAI.
- A key that doesn't start with `sk-` is read by the library as a ChatGPT sign-in token, which drops the output cap.
- A thrown network error logs a bare `model failed`.

### Checked, and not

- **Checked by the builder:** `tests/voice-interpret-route.test.ts` 39 pass, `tests/voice-interpret-providers.test.ts` 19 pass, the other voice test files passing, typecheck and lint clean.
- **Independent verification (a test-verifier that wrote none of the code): pass.** Both interpreter test files (39 and 19), every other voice test file, typecheck clean, lint 0 errors, and the full suite without `tests/safe-fetch.test.ts` (a known hang): 8,014 of 8,023 pass, the 4 failures all on the known list in `development.md`. Its own probes, with scaled timers: a fast listener answering before its limit (no backup) and after it (exactly one backup); one that ignores its abort and rejects late (one backup, one log line, no unhandled rejection); a parsed `unclear` (no backup, one line); a page abort during the fast call (409 `gone`, no backup); two chats at once; separate usage entries under `openai:gpt-6-luna` and the session's model; an utterance holding a key-shaped string and newlines, with provider errors quoting the key (nothing of it in a log line or an answer); a whitespace-only key (no listener); the failure codes the same as before the change.
- **Its notes, not changed:** the backup call is awaited directly, as the one call was before, so a backup engine that ignored its abort could hold the route past the 20 seconds; a key with spaces around it is not trimmed (a 401, then the backup).
- **Security review (a read-only reviewer): ship.** Certain from the code: the key can go only to OpenAI's own address (`gpt-6-luna` is a bundled catalog entry with its own base address; the remote catalog overlay skips every id the library ships and forces a bundled route's address on the rows it accepts; the custom provider's id is fixed and cannot take over `openai`; the library reads no base address from the environment); the question's answer and explanation cannot reach the listener; every check of the route runs before any model call; cost and abuse are not materially worse (at most two calls an utterance). **Its three findings, fixed before the push:** a page already gone still got a full 6-second fast call (an abort listener added to a signal already aborted never fires); a throw while working out the listener was a bare 500 instead of "no listener"; and the lesson's id went to OpenAI with every utterance as a session header and a cache key, where nothing that names the lesson is to go there. The third is pinned in `tests/voice-interpret-providers.test.ts`; the first two have no test of their own.
- **Left as it is, from the review:** the log's classification of a provider's error takes the first short `type` or `code` token of its message, so a provider that echoed the request unescaped could put one word of the learner's in a log line (OpenAI's error bodies do not echo input; the rule is older than this change); no test pins that a catalog overlay row for `gpt-6-luna` is dropped.
- **Not checked:** the real OpenAI service, a real model behind the fast listener, a real call on the iPhone.

## The voice's delegation with a question open, as built

Commit `47b1e1d`. **On the server's branch; not tried on the real service.** The owner's decision is row 29 of the table above; the plan and both texts were approved ("Approve, push when verified"). The detail of how it works now is in `docs/fork/voice.md`, "Hearing the learner".

**What the readout showed.** The owner's screenshot of the hidden readout from a real call:

```
live gpt-live-1.1 marin ni:on q:quiz
#7 heard 1w 2s answer
#7 box +
#7 asked answer
#7 reading 200 thinking 1083ms | openai:gpt-6-luna ok 979ms
#7 did silent
#8 heard 8w claim answer
#9 heard 6w claim answer
```

with the owner's words: "i got the model to select 'i don't know' after saying i don't know exactly, but if i phrased it in any other way then she'd just say that she can't select it for me." So the fast listener works on the real service (GPT-6 Luna answered on the owner's key in about a second), a fixed rule took "I don't know" said exactly ("Don't interrupt" was on in that call), and the two attempts in other words were taken by the voice's delegation (`claim`) and went to the Tutor, which answered that it can't select an option. A read of the code and a production build with a stand-in for OpenAI had not found it: the stand-in never raised a delegation.

What was built, in short:

- **With a question open, the voice's delegation takes no words.** `VoiceEar.holdDelegation` holds it, bound to one utterance. The interpreter's reading decides: `question` (or `to-voice`) goes to the Tutor, bound to the delegation's id; anything else closes the delegation with silent context bound to its id (`closeDelegation`, `DELEGATION_NOT_A_QUESTION_NOTE`). A held delegation is closed after 30 seconds (`DELEGATION_HOLD_MAX_MS`). With no question open, `claimForDelegation` takes the words as before.
- **Two texts, approved:** the silent note, and one sentence added to the question note ("Anything they say about this question, in any wording, including that they don't know or aren't sure, is their answer or their thinking: never hand it over, and never tell them what you can or can't do with it.").
- **The readout** shows the voice's delegations as `dlg` lines.

### Rulings made while building (for the owner to review)

1. A delegation also counts as arriving "with a question open" when the last utterance (within 15 seconds, nothing under way) was heard while a question was open, so a delegation that arrives just after an answer was sent is closed and not sent to the Tutor.
2. A second delegation for an utterance is closed as soon as it arrives.
3. A close is sent at once, outside the hand-over queue.
4. Held delegations are dropped without a note when the view closes.
5. A `to-voice` reading with a held delegation goes to the Tutor.

### Known limits

- While a delegation is held the voice may still say a short acknowledgement before the close arrives.
- With no delegation, an answer the listener misreads as `question` still reaches the Tutor after 4 seconds.
- Whether the voice obeys the new sentence and the silent note is untried on the real service.

### Checked, and not

- **Checked by the builder:** `tests/voice-ear.test.ts` 92 pass, `voice-view-ui` 32, `voice-lesson-call` 23, `voice-speak` 20, `voice-debug` 50; the other voice test files and `sign-out-storage` passing; lint 0 errors; typecheck clean from a clean cache. A stale `tsconfig.tsbuildinfo` gave a false TS2589 in `src/core/plugin-view-context.ts` until it was removed; delete it before reading that error as real.
- **Independent verification (a test-verifier that wrote none of the code): pass, no defects.** Typecheck clean from a clean cache, lint 0 errors, every voice test file passing, and the full suite without `tests/safe-fetch.test.ts` (a known hang): 8,108 of 8,117 pass, the 4 failures all on the known list in `development.md`. In a real browser at 390 x 844 with a scripted call that raises `session.delegation.created`: the owner's case (a delegation while the learner is still saying they have no idea: the utterance not cut, one interpret request with the whole sentence, sent as "I don't know", no side question, one silent close bound to the delegation's id with the exact text); a delegation just after the reading, 1.5 seconds after it, and before an utterance that begins 2 seconds later; a `thinking` reading and a model failure (the words stay in the box, nothing said, closed silently); a fixed-rule answer with a delegation 300 ms later; a `question` reading with a delegation (exactly one side question, its answer bound to the delegation's id, the words out of the box) and with none (the page asks after about 4.3 seconds); two delegations for one utterance; a delegation with nobody speaking; a question answered in words (nothing cut, both sentences in "Your answer"); no question open (the delegation takes the words, as before); and a marker phrase in every utterance that appears in no readout line and no close.
- **Not run by it:** the 30-second limit and the 15 and 4 second windows at their exact boundaries.
- **Not checked:** the real voice service (the voice obeying the new sentence and the silent note, the owner's two failed phrasings now read), a real call on the iPhone.

## The two texts, approved by the owner

Approved as written, with the plan. Change a word only with the owner's approval.

**The voice's instructions** (fixed for a call):

> You are the voice of a tutor in a learning app. The learner sees a screen with a board and a question box. You do not decide what is taught: the app hands you the lesson piece by piece, and you say it.
>
> - Always speak the language the lesson material is written in, whatever your voice's own accent.
> - Say each piece in your own words, naturally and briefly, the way a person explains something across a table. Do not add facts, examples or steps you were not given.
> - Formulas, diagrams and tables are on the board. Point to them ("on the board you can see…"). Do not read symbols out one by one.
> - When the learner speaks, stop and listen.
> - If the learner asks you to repeat or rephrase something you were given, do it.
> - If the learner asks anything that goes beyond what you were given, do not answer from your own knowledge. Say that you will check, and hand the question over.
> - When you are given a question to ask, ask it and read its options with their letters. Never hint at the answer. You do not know the answer until you are told the result.
> - When the learner answers, do not judge the answer yourself. Wait for the result, then tell them.
> - While the next part is being prepared you may say so in a few words. Do not fill the wait with new material.

**The note to the teacher** (added to one request, never stored or shown):

> The learner is taking this part of the lesson by voice. A voice will speak your message aloud, and the learner sees a board that shows only your formulas, diagrams and tables. Keep this step short: one idea, three to five sentences of prose. Put anything that has to be seen in a block of its own (a formula, a diagram, a table) and refer to it in the prose. End with a question, as usual. Do not mention this note.

## Smaller rules, approved with the plan

1. **The talk control** is an icon in the lesson's top bar, beside Notes. Its look, and every word on screen, is drafted in its phase and shown first.
2. **Teaching lessons only** in the first version: no talk control in a practice session.
3. **The language is the lesson's** (it replaces "the voice follows the language the learner speaks", which the trial showed not to hold).
4. **Captions are live only.** The lesson keeps what was taught, asked and answered, not the voice's words.
5. **What only the text view shows:** generated figures, interactive demos, a plugin's question (Coding questions). The voice says that this one needs the text view.
6. **The confidence bar and the "thinking" field aren't asked for by voice;** they can be set by tap. **Replaced by decisions 11, 11b and 12** (confidence said aloud, asked for when left out; a reason said with the answer fills "Your thinking"). Until Phase 2 is built both are set by tap, as Phase 1 has them.
7. **A multi-select answer and a spoken explanation are sent after 2 seconds of silence** (a number to tune on the owner's iPhone); a multiple-choice answer at once. Something phrased as a question to the tutor is not taken as an answer.
8. **Silence:** the call pauses itself after 3 minutes with nobody speaking, and ends after 10 more; a tap or speech wakes a paused one. The server ends any call 2 hours old. **The service allows a pause after at most 60 seconds** (it refused the 3 minutes: the first real call failed at once with "Expected a value ≤ 60, but got 180"), so the call pauses after 60 seconds, the trial page's value. Whether to keep the pause at all is put to the owner once a call has been tried.
9. **Opening the voice view mid-lesson:** the voice says in a sentence where the lesson stands, and reads the open question if there is one. It does not go back over earlier steps unless asked.
10. **No Tutor bubble and no notes drawer in the voice view;** both are a tap away in the text view.
11. **Research, demos and figures the teacher starts carry on** while the voice view is open; their results show in the text view.

## Risks and limits the owner has been told

- **A misheard or cut-off answer is submitted and graded** (decisions 5 and 10).
- **The voice may still go its own way** in a real lesson: answer by itself where it should hand over, or reword a step wrongly. It kept to a short script in the trial; a long lesson is untried.
- **A lesson written for the eye, spoken.** Decision 9 shortens the steps; how well a formula-heavy step works by ear is untried.
- **The board shows a step's visuals together,** not each at the moment the voice reaches it; a step with none shows nothing new.
- **A few seconds of waiting** between steps will sometimes be heard.
- **Cost:** 3 dollars an hour while talking and 1.20 paused, on an OpenAI API key, on top of the learner's own model.
- **The iPhone's home-screen app:** a call runs only while the app is on screen; leaving it cuts the microphone.
- **Privacy:** the sound goes from the phone to OpenAI.
- **Upstream merges:** new edits to upstream's lesson screen (one mount, the talk control) and to the turn's input (one flag). Everything else is in the fork's own files.
- **GPT-Live is known from OpenAI's code library and one trial,** not from its documentation.

## How the work is assigned (the orchestration policy in `CLAUDE.md`)

- Phase 1: one `complex-implementer` (Opus, high) for the view, the call for a lesson and what is handed to the voice; one `routine-implementer` (Sonnet, medium) for the splitter and the board, in files of its own; `test-verifier` (Sonnet, medium); one `deep-reviewer` (Opus, high) pass on the session route.
- Phase 2: one `complex-implementer` for the answers, the hand-over and the teacher's note; `test-verifier`.
- Phase 3: `routine-implementer`s; `test-verifier`.
- The lead plans, dispatches and assesses each phase's evidence; a source-level review by the lead only where the review policy's triggers apply.
