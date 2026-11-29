# Voice in a lesson

A teaching lesson on the server's site can be taken as a spoken conversation. The talk control opens a full-screen voice view: a board, live captions, the lesson's own question box, Mute and End. The learner's chosen model still writes the lesson; OpenAI's GPT-Live speaks it and listens. "Back to text" returns to the written lesson, which holds everything that happened.

**State.**
- Built: Phase 0 (the trial page), Phase 1 (the lesson speaks; answers by tap), Phase 2 (answers, confidence, reasons, messages and questions by voice; the teacher's note) and, of Phase 3, the voice and model picker and the call's time and cost in the view, and, beyond the plan's phases, the "Don't interrupt" mode. The plan, with the phases as built, is `docs/fork/plans/voice-session-plan.md`.
- **All of it is on the server's branch `claude/pensive-goldberg-7dty2m` only**, not on `side-tutor`: no Windows release, no `:latest` image. A push to that branch updates the owner's server ("Updating from GitHub after a push" in `docs/fork/server.md`).
- **On the real voice service:** Phase 1's first call failed at once on the pause setting (180 seconds; the service takes at most 60). After that fix a real call started and the voice read a question, but the owner's spoken answers were not taken ("said the letter, and the words. it just said it can't confirm an answe"). **Nothing after "a call started and a question was read" is confirmed on the real service:** the fix for that (below, "Hearing the learner"), a letter said with its option's words, the picker, the call's cost figure and "Don't interrupt" (whether the voice obeys its instruction is untried) are on the server's branch, and the owner's next call is the test.
- **Not built (Phase 3's rest):** the trial page's removal, an independent review of the session route, and the ship to both branches. **Nothing of them is described here as existing**: the trial page stays. The lesson's meter does not include voice minutes.

## What it is and where it shows

- **The talk control** (`components/voice/voice-talk.tsx`): an icon (no word) in the lesson's top bar beside Notes. It renders only where `useServerMode()` is true and the session is a teaching one; the desktop app, a practice session and a browser on a desktop copy never show it. The server-mode read lives in that leaf, so the lesson screen reads nothing new.
- **The voice view** (`components/voice/voice-view.tsx`, `VoiceView`; mounted by `components/chat.tsx` only while open): a layer over the lesson at every width, phone first. From the top: a status line, the voice and model control and Back to text; the board (`voice-board.tsx`); the real question box (`QuestionDock`) while a question is open; the captions; and a bottom row: the call's time and cost, Carry on while the call is paused, "Don't interrupt", Mute (Unmute), End.
  - **One lesson, two views.** What is taught, asked and answered is the lesson's own record: an answer by tap takes the text view's answer path, a spoken message is sent as typing it would be, and Back to text shows all of it. Back to text and End both end the call.
  - **The lesson under it is `inert`** (`[data-session-surface]`) and the view is a modal interaction layer: the lesson's shortcuts (F2, find, dictation, the Drawing Pad) do nothing, the notes shortcut is ignored while it is open, and Esc is claimed and does nothing. No Tutor bubble and no notes drawer in it.
  - **With a question open** the board is as tall as its visuals (at most a third of the view, scrolling inside) and the question box takes the rest; the captions shrink to two lines. The captions show the last six lines of both sides, "You" and "Tutor" (`LIVE_SPEAKER_LABEL`).
  - **What only the text view shows:** a plugin's question (Coding questions), interactive demos and generated figures. The view says "This one needs the text view." under the board for a plugin's question, and the voice is told in a sentence for each of the three ("Words handed to the voice" below).
- **Nothing of the lesson is stored or synced.** No new field in the chat record, no sync change: the sync protocol stays 3 and the chat format 2. The voice's own words are not stored; the captions live in memory. The one new field anywhere is the per-turn `voice` flag on a turn's input, which is dropped before the record ("The teacher's note"). **What is kept** is the learner's choice of voice and model and whether "Don't interrupt" is on, per device, in this browser's local storage (`lh:voice:voice`, `lh:voice:model` and `lh:voice:no-interrupt`, `components/voice/voice-choice-store.ts`): no words of the learner's, so all three keys are listed as view state in the sign-out storage audit and stay at sign-out. They are read when the view opens, and a missing, unreadable or unknown value is the default (the mode off). The call's time and cost are in memory only.
- **Server's site only** (phone, tablet and a computer's browser); the Windows app has no talk control. One OpenAI key, on the server.
- **Paying:** an OpenAI API key (Settings → Providers on the server), billed by the minute: 0.05 dollars a minute active, 0.02 paused, by the second, with 15 seconds charged at each session's start (the voice view shows the current call's cost: "The call's time and cost" below). The app's ChatGPT sign-in can't be used: it hands out a token only for a model in the account's own catalog, and that catalog on the owner's server lists no voice model.

### The owner's decisions and approved words

Decision numbers are the plan's; its table has the replaced rows.

- **The direction:** "i'd want it to be like option c, where it's like a natural conversation. this would primarily be a phone feature".
- **1, who teaches: "My model prepares, voice delivers."** The learner's chosen model decides what is taught (the plan, each step, the questions and their correct answers); the voice model speaks it and handles the back-and-forth; what goes beyond the step is put to the learner's model. Over the voice model teaching alone ("wouldn't that mean i'd have no underlying control of which model is being used to teach me?") and over a pipeline with no speech-to-speech model.
- **2 and 2b, the voice model:** OpenAI, and of its two voice products **GPT-Live** (over Realtime, and over a trial of both).
- **3b, where it lives** (it replaced "a session kind of its own"): "i think i want to have the voice mode to be within the lession", then "can this be done to have that separate board, but it maintains continuity by being within the lesson itself?". A voice view of the lesson with its own board, switched at any point. The owner was told: the lesson's running text isn't visible in the voice view; a step with no formula or diagram gives the board nothing new; a first version shows all of a step's visuals together.
- **4, what it is for:** any teaching lesson, from its first turn or from any later point. **6:** a board plus live captions. **8:** the server's site; the Windows app has no talk control.
- **Rules approved with the plan:** 1, the control is an icon in the top bar beside Notes; 2, teaching lessons only; 4, captions are live only; 5, what only the text view shows is said to need it; 10, no Tutor bubble and no notes drawer in the view; 11, research, demos and figures the teacher starts carry on while the view is open, and their results show in the text view.
- **The words on screen** (`src/core/voice/screens.ts`; approved with Phase 1, "i approve them"; change one only with the owner's approval). Where the same thing is said, the trial's words are reused (`VOICE_TRIAL_TEXT` in `src/core/voice/live.ts`).
  - The talk control's tooltip and label: "Talk through the lesson".
  - Buttons: "Back to text", "End", "Mute", "Unmute", "Carry on" (shown while the call is paused after silence; a tap wakes it).
  - The status line: "Asking for the microphone…", "Connecting…", "Listening", "Microphone off", "Paused. Speak or tap Carry on.", "Call ended."
  - How a call ended or failed: "This server has no OpenAI API key. Add one in Settings → Providers, then try again.", "The microphone was refused. Allow it for this site, then try again.", "The call failed.", "The call dropped.", "The call ended after 2 hours.", "The call ended after 10 minutes paused.", "The voice ended the call.", "Too many voice calls are open on this server. End one, or wait a few minutes."
  - Under the board for a plugin's question: "This one needs the text view."
  - Labels for screen readers: "Voice", "Board", "Captions".

### Rulings, limits and open items

- **Rulings made while building (for the owner to review):** the multi-select question shows no letters on screen, and the voice still reads A, B, C by position; a check that waits behind Open in the text view is shown open in the voice view (the text view's own fold state is unchanged); **Esc does nothing in the voice view** (its meaning is the owner's to decide); with a question open the board is as tall as its visuals, at most a third.
- **Risks the owner has been told:** a lesson written for the eye, spoken (how well a formula-heavy step works by ear is untried); the board shows a step's visuals together, not each at the moment the voice reaches it; the sound goes from the phone to OpenAI; on the iPhone's home-screen app a call runs only while the app is on screen.
- **Not checked / only the owner's iPhone can show:** a whole lesson by voice on the real service, the loudspeaker, the iPhone's home-screen app; the voice and model control (never looked at in a browser, and no voice or model other than the defaults tried on the real service). Seen so far on the real service: a call starting and a question being read. What was run is under "Checked, and not" in each phase of the plan.

## The call

- **The browser makes a WebRTC offer** (`components/voice/lesson-call.ts`, `LessonCall`, on the trial's browser types in `live-call.ts`): the microphone track (echo cancellation, noise suppression and automatic gain on), and a data channel named `oai-events`. It posts the offer to this server, which posts it to OpenAI and hands back the answer. There is no client secret: **the key never reaches the browser**, is never in an answer, an error or a log line, and nothing that identifies the learner or the lesson is sent to OpenAI.
- **Routes** (`app/api/chats/[id]/voice/{session,alive,hangup}`, all in `src/server/voice-lesson.ts`): `POST …/session {sdp}` returns `{sessionId, sdp}`; `…/alive {sessionId}`; `…/hangup {sessionId}`. Each needs server mode (404 otherwise), the app's own header `x-learnharness-voice: 1`, a session that exists and is a teaching one (409 `not_teaching`), and a body read within 5 seconds and 256,000 characters. They sit behind the login and the same-site `Origin` rule like any write. Starting a call and the keep-alive are writes under `/api/chats/<id>`, so the held-session rule refuses them on a session another device holds, and the page's `fetchHere` moves the session here before the start. **Hang-up is left out of that rule** (`sessionWritePath` in `src/server/sync/engine.ts`, `FORK (voice)`), so a call can be ended after its lesson moved.
- **The session's settings are the server's, except two the learner picks** (`lessonSessionConfig`, `src/core/voice/lesson.ts`): the offer may carry `voice` and `model`, each strictly one of the trial's lists (`LIVE_VOICES`, `LIVE_MODELS` in `live.ts`) or absent (the defaults); any other value is 400 ("Unknown voice.", "Unknown model.") and nothing is sent to OpenAI. Everything else is the server's:

  | Setting | Value | From |
  |---|---|---|
  | model | `gpt-live-1.1` or `gpt-live-1` | the learner's pick; default `LIVE_DEFAULT_MODEL` (`live.ts`) |
  | voice | one of 23 built-in voices | the learner's pick; default `marin` (`LIVE_DEFAULT_VOICE`) |
  | instructions | the approved text below | `VOICE_LESSON_INSTRUCTIONS` |
  | delegation | `{type: "client"}`: the voice has no tools; it hands a question over and the page answers | |
  | `idle_timeout_s` | 60 | `VOICE_IDLE_TIMEOUT_S` |
  | `wake_policy` | speech | |
  | `store` | false | |

- **The voice and model control** (`components/voice/voice-choice.tsx`): an icon button in the view's top row, left of Back to text, opening the app's menu shell with the two groups (the current one of each ticked). A pick closes the menu; Esc does nothing else while it is open. The view keeps the choice and saves it ("What it is", above). GPT-Live can't change voice or model during a call, so a pick made during a live call ends it and starts a new one in the same view, 250 ms after the last pick (`VOICE_CHOICE_RESTART_MS`; quick picks make one restart): the lesson and the open question stay, the microphone stays off if it was, and the new call opens as one opened mid-lesson does. With no call live the pick waits for the next start.
- **The call's time and cost** (`CallMeter`, `callFigure` and `formatCallFigure`, `src/core/voice/lesson.ts`; `CallCost` in `components/voice/voice-view.tsx`; the meter lives in `LessonCallState`, `components/voice/lesson-call.ts`): a figure with no words, `3:12 · $0.16`, at the start of the view's bottom row (`data-voice="cost"`, plain text with no label). It is the **current call's only**, in memory only: nothing is stored, a call started again (a pick of voice or model, a new start) begins from zero, and nothing shows until the call has gone live (`session.started`). When the call ends or fails the figure stays, stopped, until the next call.
  - **From the service's usage when it has reported some** (`session.usage.updated`, and `session.closed` when it carries usage): the time is its whole seconds, the cost is `liveUsageCost` (`live.ts`): the active and paused seconds at 0.05 and 0.02 dollars a minute, or every second at the active price when the usage has no breakdown. It then follows each report.
  - **Before any report, from the page's clock** (read once a second while the call is live): the time is the time since the call went live, and the cost is that time less the paused stretches (`session.paused` to `session.resumed`) at the active price. **It leaves out** the paused time's own charge and the 15 seconds charged at a call's start, so it reads low until the service reports.
  - **Formats:** minutes and two-digit seconds (`3:12`), `1:02:03` from an hour; the cost to the cent (`$0.16`), `<$0.01` under a cent, `$0.00` for none.
  - **The lesson's own meter does not include voice minutes.** **What the meter does include** is the interpreter's token use: "Hearing the learner" below.
- **Silence.** After 60 seconds with nobody speaking the service pauses the call (`session.paused`; speech or a tap on Carry on wakes it: `session.resumed`). The page ends a call that has stayed paused 10 minutes (`VOICE_PAUSED_END_MS`). Paused time is billed at the lower rate. The service refuses any pause above 60 seconds, which is why the plan's 3 minutes is 60.
- **The timers.** The page sends a keep-alive every 60 seconds (`VOICE_ALIVE_EVERY_MS`); the server ends a call whose page has said nothing for 10 minutes (`VOICE_SERVER_LEASE_MS`) and any call 2 hours old (`VOICE_SERVER_MAX_MS`); the page has its own 2-hour limit. A keep-alive answered 404 or 409 (the server restarted, or the session moved) ends the call with "The call dropped.". A session that moves to another device ends the call at once, not at the next keep-alive (`call.end("moved")` in `VoiceView`).
- **One call per lesson:** a new call for a lesson hangs up the old one (a reload, a second tab); a second start while one is starting is refused (409 `starting`); at most 8 lesson calls at once on a copy (429 `too_many`, `VOICE_MAX_CALLS`). A second holder check runs after OpenAI answers; a session that moved meanwhile has its new call hung up.
- **Ending.** End and Back to text send `session.close` on the channel, close the channels, the connection and the microphone, and post the hang-up; the server hangs up at OpenAI (`hangupAtOpenAI`, reused from the trial). The tab closing (`pagehide` not kept for back/forward) does the same with a `keepalive` request (`pageGone`). A call that fails closes its session too.
- **Leaving the app without closing it:** the page hides. The voice's sound is muted, the model is told silently that the learner is away, and nothing but silent context is handed over; on return it is told to recap in a sentence and carry on ("Words handed to the voice" below). The trial showed the voice playing on while the microphone was cut.
- **What the server remembers** is in memory only (a restart forgets it): each call it opened with its chat, so a keep-alive or hang-up is refused unless this server opened it for that chat. The timers never keep the process alive.

### The owner's decisions and approved words

- **7, the microphone:** always listening and the learner can interrupt (unless "Don't interrupt" is on); a mute button. The trial was on the loudspeaker and interrupting worked.
- **Rule 3, the language is the lesson's** (it replaces "the voice follows the language the learner speaks", which the trial showed not to hold; with some voices the tutor spoke another language, so the instructions say which).
- **20, the call's cost in the voice view** (Phase 3): "show the voice cost within the speaking window". Read as: the current call's time and cost, shown live in the view, with nothing stored (of three offered: stored with the lesson so the meter includes it on every device, the recommendation; shown during the call only; left out). The lesson's meter does not include voice minutes. The interpreter's token use is added to it ("Hearing the learner").
- **18, the voice and model control** (Phase 3): the tooltip and screen-reader label **"Voice and model"** (`VOICE_CHOICE_LABEL`) and the menu's two group headings **"Voice"** and **"Model"** (`VOICE_CHOICE_GROUP`), approved by the owner ("Yes, with those words"). The owner was told a choice made during a call ends that call and starts a new one.
- **Rule 8, silence:** a pause after silence, ending after a long pause, the server ending any call 2 hours old, a tap or speech waking a paused one. Whether to keep the pause at all is to be put to the owner once a call has been tried.
- **Decision 14:** Phase 2 was built with the pause fix as one change ("can you just build phase 2 into this change") after the first real call failed and the owner held the fix's push back ("Not yet"). So voice in a lesson is broken on the server until both go.
- **The voice's instructions** (`VOICE_LESSON_INSTRUCTIONS`, `src/core/voice/lesson.ts`; fixed for a call; approved with the plan; `tests/voice-lesson-route.test.ts` checks that it is what the session is opened with; change a word only with the owner's approval):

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

### Rulings, limits and open items

- **Rulings made while building (for the owner to review):** a keep-alive route, with the server ending a call whose page has gone quiet; one call per lesson and at most 8 at once; hang-up is not a session write (above); a moved lesson's call ends with "The call dropped." (the trial's sentence).
- **The plan's 3-minute pause was refused by the service** ("Expected a value ≤ 60, but got 180"); it met only the stand-in before. Nothing else in the session's settings differs from the trial page's, which the service took. `src/server/voice-lesson.ts` and the opening of `src/core/voice/lesson.ts` still say "3-minute" in a comment; the constant is 60.
- **Known limits:** a call created at OpenAI whose answer can't be read is one this server can't hang up; nothing hangs calls up when the server stops; the trial page's calls are capped apart from lesson calls; a multi-commentary queue, a commentary waking a paused call and silent context not cutting speech are assumptions about GPT-Live, read from OpenAI's Node library and one trial, not from its documentation; a maximum session length was not found.
- **Not checked:** the two server timers in real time; the pause after silence on a real call (the service took the 60-second setting: the call started).
- Checked: `tests/voice-lesson-route.test.ts`, `voice-lesson-call.test.ts`, `voice-live-call.test.ts`; the record is "Checked, and not" in the plan's Phase 1 section.

## What is spoken, and the board

- **The teacher's step is spoken as it is written** (`src/core/voice/speak.ts`, pure, no timers: the clock is passed in). `SpeakDriver` reads snapshots of the lesson as the page shows it (its view messages, whether a turn is being written, the open question, whether the page is visible) and answers what to hand over next, each piece once and in lesson order. A piece is known by its place (the n-th prose block, the n-th visual, a question's tool call id), because a streamed message's id is not stable.
- **The splitter** (`src/core/voice/blocks.ts`, `splitForVoice`) cuts the teacher's Markdown into prose and visual blocks. Display math (`$$…$$`, `\[…\]`), tables, code fences, mermaid, smiles, abc and tikz drawings and image-only lines are visual. It is safe on a message still streaming: for any prefix of a text its pieces are a prefix of the whole text's, and the last block is held back until it is certainly complete. A block counts only once it has been let go.
- **Prose goes to the voice, at most 500 tokens at a time.** A prose block is cut at sentence ends into units of at most 400 estimated tokens (`VOICE_PIECE_MAX_TOKENS`), then each is wrapped in the hand-over's own words and fitted into one commentary of at most 500 (`VOICE_COMMENTARY_MAX_TOKENS`, GPT-Live's limit); a longer one goes in parts, each after the first as a continuation. The estimate never reads low (`estimateVoiceTokens`: three ASCII characters or one other character a token).
- **Visual blocks go to the board, never to the voice.** The voice is told what the board now shows ("a formula", "2 diagrams") and to point to it; a note of that kind rides with the prose that follows it in the same step. The board (`voice-board.tsx`) draws the source with the lesson's own Markdown renderer, one scrolling column, and brings the newest into view.
- **A step** is the teacher's writing from one learner input to the next: a learner message starts one, and so does every question. The board shows the visuals of the step of the last thing handed over; a new step with none clears it.
- **The pacer** (`HandoverPacer`) lets the hand-overs out one commentary at a time. GPT-Live has no event that says an appended commentary has been spoken, so the next goes once the voice has spoken since the last one and both sides have been quiet for 1.2 seconds (`VOICE_HANDOVER_QUIET_MS`), or after 15 seconds with no word at all (`VOICE_HANDOVER_SILENT_MS`). Silent context (`session.thinking.append`) goes at once. Leaving and coming back go ahead of what is queued.
- **While the teacher writes the next step:** when the voice has said a result, or the learner's spoken answer or message went to the teacher, and the teacher is still writing after 6 seconds of quiet (`VOICE_PREPARING_AFTER_MS`), the voice is told once to say that the next part is being prepared.
- **Opening mid-lesson:** everything the lesson already shows counts as said; the voice gets the latest step as silent context (at most three commentaries' worth) and says in a sentence where the lesson stands; an open question is read. It does not go back over earlier steps. A paragraph still being written is spoken once it completes.

### The owner's decisions and approved words

- **Rule 9:** opening the voice view mid-lesson, the voice says in a sentence where the lesson stands, and reads the open question if there is one; it does not go back over earlier steps unless asked.
- **Words handed to the voice** (`src/core/voice/handover.ts`; approved with Phase 1, "i approve them"; change a word only with the owner's approval). Each is commentary (the voice says it in its own words) unless marked silent (thinking: context the voice keeps and doesn't say). `{…}` is what the page fills in. The notes on questions, results and the learner's answers are under the next two sections.
  - A piece of the teacher's prose: "Say this next, in your own words: {text}"; every part after the first: "Carry on with this, in your own words: {text}".
  - Something is on the board: "The board now shows {a formula, 2 diagrams and a table}. Point the learner to it; don't read it out." (the names are "a formula" or "formulas", "a diagram" or "diagrams", "a table" or "tables", "some code" or "pieces of code").
  - Only the text view shows it, one for each: "The next question can only be answered in the text view. Tell the learner so in a sentence, and wait.", "The lesson now has an interactive demo, which only the text view shows. Mention it in a sentence.", "The lesson now has a figure, which only the text view shows. Mention it in a sentence."
  - Silent, the lesson's latest part when the view opens: "Context only, don't say it: the lesson's latest part reads: {text}".
  - The first thing to say: at the start of the lesson, "The learner has just switched to voice, at the start of the lesson. Greet them in a sentence and say the first part is being prepared."; mid-lesson, "The learner has just switched to voice in the middle of the lesson. In one sentence, say where the lesson stands, using only the context you were given. Don't go back over earlier steps."
  - Silent, the page is hidden: "The learner has left the screen and can't hear you. Stop talking and wait until you are told they are back."
  - The page is shown again: "The learner is back. Recap in one short sentence where you were, then carry on."
  - The next part is still being written: "The next part is still being prepared. Say so in a few words, then wait."
  - A tap on Carry on: "The learner tapped to carry on. Say in a few words that you are listening."
  - A delegation when the page has no answer for it (a fallback that the voice view does not use): "You can't look that up by voice yet. Tell the learner so in a sentence, and that they can ask the Tutor in the text view."

### Rulings, limits and open items

- **Rulings made while building (for the owner to review):** everything already complete counts as said when the view opens; a step runs from one learner input to the next, and a new step with no visuals clears the board; the pacer's numbers (1.2 seconds, 15 seconds); "the next part is being prepared" is said once and only after 6 seconds of quiet.
- **Known limits:** a lesson step written at length is spoken in several commentaries, one after another, with the pacer's pauses; whether GPT-Live queues several commentaries, whether a commentary wakes a paused call and whether silent context cuts speech are assumptions about GPT-Live; a few seconds of waiting between steps will sometimes be heard.
- **Only the owner's iPhone can show:** how a formula-heavy step sounds, whether the pacer's 1.2 seconds feels natural, and how the voice treats the board notes in a long lesson (the trial kept to a short script).
- Checked: `tests/voice-blocks.test.ts` (the splitter, with the prefix property), `voice-speak.test.ts`, `voice-board.test.tsx`.

## Questions and answers by tap

- **A question opens in the real question box** inside the voice view (`QuestionDock`, expanded), and the voice is handed its text and options with their letters, in the order and with the letters the box shows (the same seeded shuffle: `voiceQuestionOf`). **The voice is never handed the answer while the question is open:** the function reads the question's words and options only, and `tests/voice-speak.test.ts` checks that the note for an open question, with the question's answer and explanation set to marker text, carries neither.
- **An answer by tap goes through the lesson's own path** (`submitAnswer` in `components/chat.tsx`, the one the text view uses), with the reading-thinking text the text view keeps. A tap always works and wins over anything spoken; one answer is sent per question.
- **The result is handed to the voice to say, once the learner answered** (`voiceResultOf`, from the graded answer the lesson saved): for multiple choice, whether the learner said they don't know, whether it was right, what they chose, what was right, and the teacher's explanation, as the page grades it; for an ask question with only options chosen, the choice; for a written answer or an ask question with words, only that it was sent (it is not judged); for a skipped question, that it was skipped. A result for a question answered before the view opened stays unsaid.
- **The teacher's next step is spoken as it arrives;** the wait is covered by the result being spoken, then by the one "being prepared" note.

### The owner's decisions and approved words

- **5, answering a question:** "Sent at once; the voice asks back when unsure." A tap on the question box always works. The owner was told a misheard answer can be submitted and graded. Chosen over "marked, then I confirm" and over tap only. Decision 11b narrows "sent at once" to answers that carry a confidence ("Hearing the learner").
- **15, the question note** (`askQuestion`; the sentence "The learner answers aloud or on the screen. Don't react to their answer; you will be told the result." replaces the approved "The learner answers on the screen."; the rest of the approved note is unchanged). Parts joined with spaces, `{…}` filled in:
  - "Ask the learner this question, then wait. Don't hint at the answer. The learner answers aloud or on the screen. Don't react to their answer; you will be told the result."
  - "Question: {prompt}", then the details if the question has any, then "Options: A: {label}. B: {label}." (letters as the box shows them);
  - for a multi-select question: "More than one option can be chosen."; for a quiz: `They can also choose "I don't know".`; for a question with no options: "They answer in their own words."
- **The result note** (`resultNote`; `{chosen}` and `{right}` are `"A: label"` in quotation marks, joined with " and "; the explanation part is added only when the teacher wrote one):
  - right: "The learner answered {chosen}. That is correct. Tell them so. Explain in a sentence or two: {explanation}"
  - wrong: "The learner answered {chosen}. That is not right; the answer is {right}. Tell them kindly. Explain in a sentence or two: {explanation}"
  - I don't know: "The learner said they don't know. Tell them that's fine: the answer is {right}. Explain in a sentence or two: {explanation}"
  - an ask question with options chosen: "The learner chose {chosen}. Acknowledge it in a few words."
  - a written answer: "The learner sent their answer. Say in a few words that it is being looked at. Don't judge it."
  - skipped: "The learner skipped the question. Acknowledge it in a few words."

### Rulings, limits and open items

- **A question still being written** is not handed over, and nothing after it is, until it is complete. A plugin's question is never read (the text view only).
- **Known limits:** a misheard or cut-off spoken answer is submitted and graded (decisions 5 and 10); the result note for a quiz carries the right answer, which the voice is given only after the answer.
- **Not checked:** the voice following "Never hint at the answer" and "do not judge the answer yourself" in a real lesson.
- Checked: `tests/voice-speak.test.ts` (no path hands over an answer or explanation), `tests/voice-view-ui.test.tsx`.

## Hearing the learner

- **Utterances** (`src/core/voice/hear.ts`, pure; the clock is passed in). GPT-Live has no end-of-utterance event: `UtteranceCollector` joins the learner's `session.input_transcript.delta` fragments, and an utterance ends after a stretch with no new fragment: **1 second** for a single-choice answer and for the reply to "how sure are you" (`VOICE_ANSWER_SETTLE_MS`), **2 seconds** for a multi-select answer, a spoken explanation, a free answer and a message to the teacher (`VOICE_LONG_SETTLE_MS`).
- **Not the voice's own echo** (`isVoiceEcho`): the call keeps the voice's words of the last 15 seconds. An utterance of three words or more is dropped when at least 0.6 of its neighbouring word pairs are in them. It runs first, in every mode, **except with a question open**: there an utterance is never dropped when the fixed rules take it as an answer, it is an option's own words (`isOptionWords`: the option's whole label, or two or more of its words in their order, and no other option's), or it is a letter said with option words (`isLetterWithOptionWords`: after an optional lead-in, the letter first or last with the option's words covering the rest, and an optional confidence after it; whether or not the two name the same option, since a disagreement is the model's to read), because the learner repeats what the voice has just read. Fewer than three words is never taken for an echo (a bare "B" right after the options were read must reach the rules).
- **The fixed rules come first** (`recogniseAnswer`, `recogniseConfidence`). They answer only when the **whole utterance** is one of the clear forms below, and return nothing otherwise; they never guess. The text may hold only letters, digits, whitespace and `. , ; : ! ? % $ € £ ¥ ' ’ - – —`; a question mark, the word "or", and a sign before a number (`-90`, `+90`) send it to the model. They apply to a question with options.
  - **A choice:** a letter ("B", "b."), "option", "answer", "letter" or "choice" and a letter, optionally after "the" ("the answer is option B"); a position: "the second one", "the second", "first" to "eighth", "1st" to "6th", "the last one" ("last" needs "the" or a noun); a count only when the question has that many options and it is the whole utterance: "2", "number two", "option 2", "option two" (the bare words "two" or "5" alone go to the model); the option's own words, whole ("half as large"; an option whose label is one letter is read as a letter).
  - **A letter with that option's own words** (decision 19): the letter, then the words ("B, half as large", "B half as large", "B: half as large") or the words, then the letter ("half as large, B"), with at most one separator between, after the lead-ins above or "option", and with a confidence after it ("B, half as large, 90 percent", "half as large, B, 50 percent"). The words are the label whole or two or more of its words in their order ("B, half as" counts; "B, half" does not), and **the letter and the words must name the same option**. "A" and "I" count here, since the words settle that it is a letter ("A, twice as large"). When several options' labels hold the words, the letter picks among them. **To the model instead:** a letter with another option's words ("B, twice as large"), a letter with the words and a reason ("B half as large because it halves"), and a question ("is it B, half as large?").
  - **The letters "a" and "i"** are also English words: they count only right after "option", "answer" or "letter" (not after "the"), or as the first word of the utterance with nothing after it but a separator, "and" or "with". So "it's a", "I'd say a" and "a hundred percent" go to the model.
  - **Lead-ins and hedges:** the lead-ins "it's", "it is", "I say", "I'd say", "I would say", "let's say", "I choose", "I pick", "I go with", "I'll go with", "I will go with", "I'd go with", "I would go with", "go with", "my answer is", "the answer is"; the hedges "I think", "I guess", "probably", "maybe" right before or right after the choice. Only these fillers may go with it: "um", "umm", "uh", "uhh", "er", "erm", "hmm", "ok", "okay", "please" anywhere, "so" as the very first word, and the separators the transcript gives. Anything else ("yes B", "B so", "B because …", an emoji) goes to the model.
  - **Several options** for a multi-select question: plain choices joined by "and", "plus", a comma or nothing ("B and D", "B, C"). A single-select question takes one choice. A letter "a" or "i" or a count never joins another choice.
  - **"I don't know"** for a quiz, whole: "I don't know", "I do not know", "don't know", "dunno", "no idea", "I have no idea", "I don't know the answer", "no clue", "I have no clue".
  - **A confidence** only for a quiz, only after a choice: "percent" (or "%", "per cent") is required, after a number from 0 to 100 in digits or words ("90", "ninety", "seventy five", "a hundred"), with optional hedges before it ("about", "around", "maybe", "I'm", "roughly", "probably", "at least") and "sure", "confident", "certain" or "confidence" after it. It follows a separator (comma, full stop, "and", "with") or comes straight after a choice that isn't "a" or "i". "B, 90 percent", "B 90%", "B with ninety percent confidence" are taken; "B, 90" is not.
  - **The reply to "how sure are you"** (`recogniseConfidence`): the whole utterance is a number, with "percent" optional from 20 up (`VOICE_BARE_CONFIDENCE_FLOOR`): "ninety", "um, I'm about 60 percent sure". "ten" or "three" alone go to the model.
- **The interpreter** (decision 13): what the rules can't settle goes to the learner's own teaching model. `POST /api/chats/<id>/voice/interpret {text, mode, toolCallId?}` (`src/server/voice-interpret.ts`, `app/api/chats/[id]/voice/interpret`) runs one call on the session's own conversation model with no tools, at the lowest thinking level the model allows (an output cap of 400 tokens, 4,000 where the model must think) and a 20-second limit (the page waits 25). The call is `interpretOnEngine`, made the way the Tutor's side question is: the engine's own stream function for every provider kind (ChatGPT, the Claude Code CLI, API-key and custom providers), read to its end. Modes: `answer`, `confidence` (after "how sure"), `idle` (no question open).
  - **The server's checks:** server mode, a teaching chat, the app's header and the bounded body read as the other routes; the utterance at most 2,000 characters; a live voice call for this chat (409 `no_call`); the open question is read from the record, never from the client (409 `no_question` when none, `question_open` for an idle read with one open, `question_changed` when the named question is no longer the open one); one call at a time per chat: a newer utterance aborts the older (409 `superseded`). The prompt carries the question's words and options only, never its answer or explanation. **The only thing written to the record is the call's token use** (`recordInterpretUsage`): one entry on the session's meter for each model call that reached the model (also a call the provider answered with an error, when it reports tokens), one step with the call's tokens, a fresh id that names no message, in the shape a Tutor answer's has (`appendTurnUsage`), priced by the meter like any other step; the open lesson reads it on `record-changed`. A session another device holds drops the write. Each call adds a row to the meter's list of turns.
  - **Failures** answer with a `code`: `no_model` (503: no model is set up for the session), `no_key` (503: its provider has no key or sign-in), `model_failed` (502), `empty_reply` (502: the model's reply had no text at all, a reasoning model answering only in its thinking, which is the model failing and not "unclear"), `timeout` (504); `superseded` and `gone` stay 409.
  - **The log line**, one for a request that doesn't end in a usable reading: `[LearnHarness] Voice interpret: <provider:model>; mode <mode>; <what>`, where what is `model failed` (with a classification: an HTTP status, an error's name, code or type when each is a short token, or one of the app's own ChatGPT sentences by name; never the provider's text), `timeout after <n> s`, `no model`, `no key`, `reply not understood (length <n>, has|no "{")`, or `unclear`. It never carries the learner's words, the question, its options, the model's reply or the provider's text.
  - **The reply is read strictly** (`parseInterpretation` and `readInterpretation`, `src/core/voice/interpret.ts`): the one JSON object in the text, bare, in a ```json fence or with prose around it (none, or more than one, is unclear); option numbers from 0, or an option's letter as the voice read it ("B", "option B"), in range and distinct, at most one for a single-select question; a number given as a string ("2") is not read, since it could be counted from 0 or from 1; "I don't know" only for a quiz; a confidence a number from 0 to 100, or one in a string ("90", "90%"), snapped to the bar's six stops (0, 30, 50, 70, 90, 100), only for a quiz; texts at most 2,000 characters; an idle read accepts only a message with text; anything that doesn't fit is "unclear".
  - **On the page** (`browserInterpret`): a 409 is dropped silently, except `no_call` (no call for this lesson on the server), which counts as a failure; any other failure, the time limit included, reads as unclear with its reason (`ReadingFailure`: `model_failed`, `timeout`, `no_model`, `no_key`, `empty_reply`, `no_call`), so the voice asks back. The last reason is `data-voice-last-interpret` on the view's root, in memory only, with no words on screen.
- **When the model can't read the words** (a failure of the list above, or a reply that didn't fit, never a model's own "unclear"), with a question open and not while asking how sure, `looseChoice` (`hear.ts`) reads them once more, an allow-list of the shapes the trial page took on the owner's iPhone. Never for a multi-select question; the letters "a" and "i" stay strict. After the fillers and any "because …" (cut off), the utterance must be exactly one choice, with at most one lead-in ("the answer is", "answer is", "it's", "it is", "I'll, I will, I'd or I would go with", "I'd say", "let's say", "I say", "I think", "I guess", "I think it's", "I guess it's", "definitely", "probably", "maybe") or one ending ("is the answer", "for sure", "definitely", "I think", "please"). A choice is one letter B to H, optionally after "option", "answer" or "letter" (not a letter that is a word of an option), or one option's own words, whole, or a letter with the same option's own words in either order ("B, half as large", "half as large B"; a letter with another option's words is not taken). A question mark anywhere, or anything else, is not taken.
- **Every spoken answer that can't be worked out is asked back**, with the approved note (`ASK_BACK_NOTE`), as often as it happens.
- **Confidence by voice** (decisions 11 and 11b). The level is snapped to the nearest of the six stops, **exactly between two going to the higher** (decision 16: "80 percent" is 90, "40 percent" is 50). A multiple-choice answer said with a confidence is sent at once. One said without: the option is marked in the question box, the bar stays, and the voice asks how sure; the next utterance is read for it (rules, then the interpreter); a second ask if it isn't understood; if that isn't understood either, the voice points to the bar and the answer stays marked for a tap on Submit answer. A tap on the bar while the voice is asking wins over what is said after. "I don't know" carries no confidence and is sent at once. A question with no bar (ask, explain) is sent at once.
- **"Your thinking"** (decision 12): a reason said with the answer, as the interpreter reads it, is written into the box's field and goes with the answer. With no reason given the field stays empty; the voice never asks for it.
- **How an answer is made** (`components/voice/voice-ear.ts`, `VoiceEar`): the option is marked in the real question box through a handle on `QuestionDock` (`QuestionVoiceHandle`, `FORK (voice)` in `components/question-dock.tsx`), the bar moves, and the answer goes through the box's own Submit path. If the box can't send it now (compaction, a submission under way) it is tried again every 500 ms for 10 seconds, then left marked for a tap and the voice says so. While words are being worked out the lesson's hand-overs are held. A newer utterance supersedes an older one still being worked out; for an answer in words or a message the older words are joined on.
- **Messages to the teacher.** With no question open and the lesson waiting for the learner, what the learner says is read in `idle` mode (no fixed rules); a `message` is sent through the lesson's own send, as typing it would be, once the voice has been quiet for a second (`VOICE_QUIET_MS`) and has nothing queued; held more than 10 seconds it is dropped (`VOICE_MESSAGE_HOLD_MAX_MS`). While the teacher is writing, or for a plugin's question, nothing is read for the lesson.
- **A question for the tutor** (the voice's delegation, `session.delegation.created`): the page takes the learner's words (the utterance under way, the last unused one if it ended within 15 seconds, else the next within 4 seconds), asks upstream's side-question route for the step on screen (`components/voice/voice-side.ts`, `POST /api/chats/<id>/side-chats`, the body the Tutor sends; the step's existing conversation if it has one), and hands the answer back bound to the delegation's id, as prose with formulas, diagrams and tables left out (the full answer is in the Tutor window). It limits one to 60 seconds, runs them one at a time in order, and stops when the view closes or the call ends. The exchange is an ordinary side conversation: the teacher receives it with its next turn, and its cost is added to the session's meter as for the Tutor. A failure or refusal hands back a sentence saying it couldn't be looked up. An utterance is used once: one sent as an answer or a message can't also be a delegation's question, and the reverse.

### The owner's decisions and approved words

- **19, a letter said with the option's own words** (it replaces a limit kept in the answer fix: such an utterance was dropped as the voice's own echo): "also no, saying both the letter and the phrase should still select the answer. it being one or the other is unacceptable, it's supposed to be like a conversation". The owner was told the limit had guarded against an echo answering for the learner, and that the trial page, with no echo guard, never mis-triggered on the loudspeaker.
- **7 and rule 7, the microphone and settle times:** always listening, interrupting allowed; a multi-select answer and a spoken explanation end after 2 seconds of silence, a number to tune on the owner's iPhone.
- **10, a spoken explanation:** sent when the learner stops talking, like a multiple-choice answer (over "when I say I'm done", the recommendation, and over the voice asking "Is that your answer?"). The owner was told a long pause to think can be taken as the end, so a half explanation can be submitted and graded.
- **11, confidence by voice:** "i want it to function purely by voice, so you should be able to say how confident you are and it can infer what confidence level that means". **11b:** a multiple-choice answer with no confidence said: the voice asks, then sends (over sending at once at the resting 50%, and over sending with no confidence). **12:** what the learner says with the answer fills "Your thinking"; the voice never asks for it.
- **13, what works out what was said:** the learner's own teaching model, with the clear cases (a letter, an ordinal, a percentage) recognised at once by fixed rules (over OpenAI's Decisions on the same key, and over fixed rules only). The owner was told it is slower: 2 to 5 seconds between speaking and the answer being sent, more on a thinking model, on that model's tokens.
- **16:** a confidence exactly between two stops goes to the higher stop (over the lower stop, the recommendation).
- **17, a spoken answer that can't be worked out, again and again:** the voice keeps asking the learner to say it again. The owner declined a note that would, after the same failure twice on one question, send the learner to the screen once ("Answers can't be taken by voice right now. Tell the learner in a sentence to answer on the screen."): "Keep asking instead".
- **The notes to the voice for the learner's answers** (`src/core/voice/handover.ts`; approved with Phase 2, "Approve both"; change a word only with the owner's approval). Each is a commentary:
  - an answer said with no confidence (11b): "The learner chose an answer but didn't say how sure they are. Ask them in a few words how sure they are. Don't comment on the answer."
  - the reply wasn't understood, asked once more: "That wasn't clear. Ask once more, briefly, how sure they are, for example as a percentage."
  - still not understood, the answer stays marked for a tap: "Tell the learner in a sentence that they can set how sure they are on the screen and tap Submit answer."
  - what was said couldn't be taken as an answer and nothing was sent (5): "What the learner said couldn't be taken as an answer, and nothing was sent. Ask them briefly to say their answer again."
  - the answer to a question for the tutor, bound to the delegation's id: "Here is the answer to what the learner asked. Say it in your own words, briefly: {text}"
  - the side question failed or was refused: "That couldn't be looked up just now. Tell the learner so in a sentence."
- **The interpreter's prompt** (`interpreterPrompt`, `src/core/voice/interpret.ts`; approved with Phase 2, "Approve both"; short and literal, one JSON object back). It is given the open question's words and options only. `{…}` is what the server fills in.

The system text, the same for all three modes:

> You read what a learner said aloud in a spoken lesson and work out what they meant. You never answer the question yourself and never guess. Reply with one JSON object and nothing else.

The reply's shape, `{shape}` below: `{"kind": …, "options": [numbers], "dontKnow": true or false, "text": string or null, "confidence": 0, 30, 50, 70, 90, 100 or null, "thinking": string or null}`

The question, in the two modes that have one (`{question}`):

> Question: {prompt}
> Details: {details, when there are any}
> Options, numbered from 0 in the order on screen:
> {0 = A: label, one line for each}
> Exactly one option may be chosen. (a multi-select question: More than one option may be chosen.)
> An answer that is none of the options may be given in the learner's own words. (an ask question only)
> The learner may also say they don't know. (a quiz only)

With no options: "It is answered in the learner's own words."

The user message, mode `answer`:

> A question is open on the learner's screen.
> {question}
> The learner said: "{utterance}"
> Reply with JSON of this shape: {shape}
> - "answer": they answered. "options": the numbers of the options they chose. "dontKnow": true when they said they don't know. "text": their answer in their own words, when the question is answered in words or their answer is none of the options; otherwise null. "confidence": only when they said how sure they are, the nearest of 0, 30, 50, 70, 90, 100 (a value exactly between two goes to the higher); otherwise null. "thinking": only the reason they gave for their answer, in their words; otherwise null.
> - "question": they asked the tutor something instead of answering. A question is never an answer.
> - "to-voice": they asked the voice itself to repeat, slow down or wait.
> - "unclear": you can't tell what they answered.

Mode `confidence`:

> The learner chose an answer to this question and was then asked how sure they are.
> {question}
> The learner said: "{utterance}"
> Reply with JSON of this shape: {shape}
> - "answer": they said how sure they are. "confidence": the nearest of 0, 30, 50, 70, 90, 100 to what they said (a value exactly between two goes to the higher). If they also changed their answer, "options" holds the new choice, otherwise [].
> - "question": they asked the tutor something instead.
> - "to-voice": they asked the voice itself to repeat, slow down or wait.
> - "unclear": you can't tell how sure they are.

Mode `idle`:

> No question is open. The lesson is waiting for the learner.
> The learner said: "{utterance}"
> Reply with JSON of this shape: {shape}
> - "message": something for the teacher (a reply, a remark, a question about the lesson, a request to go on). "text": what they said, cleaned of filler words, in their words.
> - "to-voice": they asked the voice itself to repeat, slow down or wait.
> - "unclear": you can't tell, or it was only a sound or a filler.
> The other fields are null or empty.

### Rulings, limits and open items

- **Rulings made while building (shown on the Phase 2 review page and approved with it, not one by one):** the settle times (1 second, 2 seconds) and 15 seconds for how far back a delegation looks for its words; the fixed rules are strict on purpose, anything doubtful goes to the model, which is slower; a bare number after "how sure?" counts by rule only from 20 up or with "percent"; not understood twice when asked how sure, the answer waits for a tap; a bar the learner moves while the voice is asking is the value sent; a message waits for the voice to be quiet and is dropped after 10 seconds; a side answer is spoken as prose with its formulas left out; the interpreter's token use goes on the session's meter, one entry for each model call.
- **Known limits:** a letter with words that several options share ("B, as large") is taken as that letter; an echo of one or two words isn't told from the learner, so with no question open it can reach the teacher as a message once the voice is quiet; a message held more than 10 seconds while the voice talks is dropped without a word; the interpreter adds 2 to 5 seconds to anything the rules don't take; a misheard or cut-off answer is submitted and graded.
- **Not checked / only the owner's iPhone can show:** the fix for the owner's first spoken answers (the real service's spelling of a spoken letter, and whether the model returned no text, are still not known: the log line and the next call are the test), a real model behind the interpreter (whether it follows the JSON shape, and how long it takes on a thinking model), real echo on a loudspeaker, and the settle times with real speech. What was run, including an independent verification that first failed and the review's fixes, is "Checked, and not" under Phase 2 in the plan.
- Checked: `tests/voice-hear.test.ts` (the rules as a table of over a hundred cases), `voice-ear.test.ts`, `voice-interpret-route.test.ts`, `voice-interpret-providers.test.ts` (the interpreter's call through each provider kind's real stream function against a scripted backend, and the usage entry it records), `voice-side.test.ts`; the letter with its words in `voice-hear.test.ts` and `voice-ear.test.ts`. The picker: `tests/voice-choice.test.tsx`, with cases in `voice-lesson-route.test.ts`, `voice-lesson-call.test.ts` and `voice-view-ui.test.tsx`; the storage audit: `tests/sign-out-storage.test.ts`.

## "Don't interrupt"

A toggle in the voice view for noise in a public place. With it on, the voice keeps talking through background noise and other voices; only a stop phrase interrupts it. Off, nothing changes.

- **The button** (`components/voice/voice-view.tsx`, `data-testid="voice-no-interrupt"`): in the bottom row, directly left of Mute, a hand icon and the words "Don't interrupt". **Below 480 px of width the icon alone**: the words stay as the tooltip and for screen readers. A toggle (`aria-pressed`); pressed, the colours are inverted. Off to start.
- **Kept per device:** `lh:voice:no-interrupt` in the browser's local storage, `"on"` or absent (`readNoInterrupt`, `writeNoInterrupt`, `components/voice/voice-choice-store.ts`), read when the view opens. No words of the learner's, so it is listed as view state in the sign-out audit and stays at sign-out (`components/settings/sign-out-storage.ts`). Switching it never restarts the call.
- **What the voice is told** (`LessonCall.setNoInterrupt`, `components/voice/lesson-call.ts`; `session.instructions.append`, the two texts below): the on text when a call starts with the mode on (at `session.started`, before the first hand-over) and when it is switched on during a call; the off text only when it is switched off during a call that was told the on text. A mode never on tells the voice nothing.
- **What the app discards** (`VoiceEar.read`, `components/voice/voice-ear.ts`): with the mode on, an utterance that **began while the voice had more to say** (it was speaking, spoke within the last second, or had pieces queued: `voiceBusy`) is let go unread, with no model call, unless it holds a stop phrase. An utterance that began when the voice was quiet is taken as before, so speech heard once the voice has finished can still be taken as the learner's.
- **The stop phrases** (`VOICE_STOP_PHRASES`, `src/core/voice/no-interrupt.ts`): "stop", "wait", "hold on", "pause", "one moment", "excuse me". `findStopPhrase` matches whole words, ignoring case and with any spacing inside a phrase; "stopped" or "waiting" are not phrases, and the phrase is taken out of the words with its punctuation tidied.
- **What a stop phrase does:** the lesson's hand-overs are held (`LessonCall.setStopHeld`), so the voice is not handed the next piece. The words that came with the phrase ("hold on, why does it double?") are read as if the voice were quiet; a phrase alone reads nothing, and the learner's next utterance is read as if the voice were quiet (an answer, a message, a question for the tutor). The hold lasts while the learner keeps talking and ends 10 seconds after the last fragment (`VOICE_STOP_HOLD_MS`).
- **When the hand-overs resume,** once: when what was said has been dealt with (an answer sent, a message sent or dropped, an ask-back, nothing to take), or after those 10 seconds with nothing more. A question the voice hands over for the tutor (a reading of kind "question", or a delegation claiming the words) waits for the answer to be handed to the voice (`noteDelegationAnswered`). A message to the teacher is not made to wait for the voice's quiet while the hold lasts. A stop phrase said to a quiet voice is only taken out of the words ("wait" alone is nothing). Closing the view releases the hold.

### The owner's decisions and approved words

- **21, noise in a public place:** "interruptions might be a problem if you're in a public place", then "can you have the non interruption mode be a toggle, and have it only interrupt when you say specific word or phrases". While it is on, the voice keeps talking through noise and other voices; only a stop phrase interrupts it; anything else heard while the voice has more to say is discarded by the app; the learner answers when the voice has finished. The owner was told the discarding is certain and the voice keeping on depends on it following an instruction (the stricter fallback is the microphone closed while it speaks), that cutting in with an answer mid-reading is given up while it is on, and that speech heard once the voice has finished can still be taken as the learner's.
- **21b, the stop phrases:** a short fixed list: "stop", "wait", "hold on", "pause", "one moment", "excuse me" (over a name first, as in "Tutor, stop", and over a phrase the learner types).
- **21c, its name:** "Don't interrupt" (`VOICE_NO_INTERRUPT_LABEL`, `src/core/voice/screens.ts`; over "Public place" and "Stop words only").
- **21d, where:** its own button beside Mute in the voice view's bottom row (over a switch in the voice and model menu, the recommendation). Off to start, kept per device.
- **21e, the plan and what the voice is told:** approved ("Approve, build it"). After a stop phrase the app waits for the learner; when what they said has been dealt with, or after 10 seconds of silence, the lesson carries on where it was. The two instructions (`NO_INTERRUPT_ON_NOTE` and `NO_INTERRUPT_OFF_NOTE`, `src/core/voice/handover.ts`; change a word only with the owner's approval):

> On: From now on, keep speaking through background noise and other people's voices. Do not stop or react when you hear speech while you are talking, unless the learner says one of these: "stop", "wait", "hold on", "pause", "one moment", "excuse me". When you hear one of them, stop at once and listen.
>
> Off: From now on, stop and listen whenever the learner speaks, as before.

### Rulings, limits and open items

- **Rulings made while building (for the owner to review):** a stop phrase only starts a hold when the utterance began while the voice was busy; the hold's 10 seconds count from the last fragment heard; a question handed to the tutor holds until its answer is spoken; the on text is sent at the start of a call, not on the first stop; the pressed look inverts the colours.
- **Known limits** (from the independent verification): "can't wait" or "it's a stop sign" count as stop phrases; the mode switched off during a hold leaves the hold until its 10 seconds are up;
- **Not checked / only the owner's iPhone can show:** whether the voice obeys the instruction to keep talking through noise (untried on the real service). **The fallback the owner was told** if it doesn't: the microphone closed while the voice speaks, which costs the learner's ability to interrupt (decision 7). The button's look at 320 to 440 px was run in a browser with a scripted call.
- Checked: `tests/voice-no-interrupt.test.ts` (the phrases and `findStopPhrase`), `tests/voice-ear.test.ts` (discarding, the hold and its single release, a question for the tutor), `tests/voice-lesson-call.test.ts` (the instructions and the hold), `tests/voice-view-ui.test.tsx` (the button, its storage, the two texts word for word), `tests/sign-out-storage.test.ts`.

## The teacher's note

- **When the voice view is open,** every request the page sends to the teacher carries a flag, `voice: true`, on the turn's input (`components/session-core.ts`, the optional `voiceTurn` dependency of `SessionModel`; `components/chat.tsx` passes whether the view is open). The server reads it with `voiceTurnRequested` (`src/core/input-events.ts`); `parseChatInput` drops it, so it is never stored.
- **The server honours it only** on the server's site (`serverModeEnabled()` in `src/server/chat-handler.ts`) and for a teaching session (`record.kind !== "practice"`), and only for the teacher agent (`kind === "teacher"` in `src/agent/teacher-agent.ts`).
- **Where the note is added:** `withVoiceNote` (`src/agent/voice-note.ts`) wraps the conversion of the conversation for the model, the way the empty-reply nudge is added: the turn's first model request gets the note as one user message at the end of the converted messages, and it is used up there. It is never in the agent's state, the record, sync or the events the page receives, and no later request of the turn or a later turn carries it. It is not a change to the system prompt, so the prompt cache and the segments in Settings are untouched.
- **What never sees it:** the prober, practice sessions, the Tutor's side questions, the interpreter, the helpers, and a turn the learner takes in the text view.

### The owner's decisions and approved words

- **9, how the teacher writes while the voice view is open:** told that voice is on and writes shorter steps (over writing exactly as today, and over two versions of every step). The parts of a lesson taken by voice read terser in the text view. Its wording is the owner's: approved with the plan.
- **The note to the teacher** (`VOICE_TEACHER_NOTE`, `src/core/voice/lesson.ts`; change a word only with the owner's approval):

> The learner is taking this part of the lesson by voice. A voice will speak your message aloud, and the learner sees a board that shows only your formulas, diagrams and tables. Keep this step short: one idea, three to five sentences of prose. Put anything that has to be seen in a block of its own (a formula, a diagram, a table) and refer to it in the prose. End with a question, as usual. Do not mention this note.

### Rulings, limits and open items

- **Rulings made while building (for the owner to review):** the note goes to the teacher agent only (not the prober, never practice), on the first request of a turn.
- **Known limits:** the note is a trailing user message after a tool result, which Anthropic's and OpenAI's own APIs take; other compatible endpoints were not tried. The teacher may still mention it, although the note asks it not to. Whether a model keeps a step to three to five sentences with a formula-heavy topic is untried.
- **Not checked:** a real model given the note; the lesson's text view after a turn written under it.
- Checked: `tests/voice-teacher-note.test.ts`.

## The trial page

- **Phase 0 of the plan** (`/voice-trial`, `app/voice-trial/page.tsx`, `components/voice/voice-trial.tsx`): a short scripted spoken conversation with GPT-Live to try on a device (an explanation, one multiple-choice question answered by voice or tap, captions, mute, a readout of what the phone reports), with its own routes `app/api/voice-trial/{session,hangup,chatgpt-models}` (`src/server/voice-trial.ts`) and its own rules (`src/core/voice/live.ts`, `components/voice/live-call.ts`). Server mode only; reached from a "Voice trial" link at the foot of Settings → Cloud (`components/settings/cloud-server-section.tsx`). Its calls end after 10 minutes and are capped apart from lesson calls.
- **The lesson's call reuses its helpers** (`hangupAtOpenAI`, the key scrubbing, the timers, the types of `live-call.ts`, the trial's four failure sentences), which is why those files stay a while.
- **It is still there, unchanged. Phase 3 removes the page, its routes and its link** when the voice view ships.

### The owner's decisions and approved words

- **The owner tried it** on the iPhone's loudspeaker in the home-screen app: "the voice works", "it spoke first and stuck to the script", "i was able to interrupt and it would listen", "both a and sayingthe asnwer worked", "replies were quick"; leaving the app: "i heard the voice keep playing but my mic stopped. when i reopened it, my mic worked seamlessly"; and "theyre speaking different languages" (with some voices the tutor spoke another language; the owner was told to use `marin` or `cedar`).
- The plan approved ("i approve the plan, start with phase 0"). The trial's own words are the builder's, for the trial only.

### Rulings, limits and open items

- **Not reported:** which model was used, how a wrong answer and "I don't know" went, a delegation, the pause after silence, what a minute cost.
- **The OpenAI key** is the one in Settings → Providers; the trial's `chatgpt-models` route reports whether the ChatGPT sign-in's catalog lists a voice model (it listed none).
- Checked: `tests/voice-trial-route.test.ts`, `voice-trial-ui.test.tsx`, `voice-live-core.test.ts`, `voice-live-call.test.ts`.

## Code and tests

- **Fork-owned files:**
  - the pure rules, browser-safe: `src/core/voice/{live,lesson,screens,handover,blocks,speak,hear,interpret,no-interrupt}.ts`;
  - the server: `src/server/voice-lesson.ts`, `src/server/voice-interpret.ts`, `src/server/voice-trial.ts`, `src/agent/voice-note.ts`, and `app/api/chats/[id]/voice/{session,alive,hangup,interpret}`, `app/api/voice-trial/*`, `app/voice-trial/page.tsx`;
  - the page: `components/voice/{voice-talk,voice-view,voice-board,voice-choice,voice-choice-store,lesson-call,live-call,voice-ear,voice-side,voice-trial}.ts(x)`; the sign-out audit lists the three per-device keys (`components/settings/sign-out-storage.ts`).
- **Edits to upstream's files** are marked `FORK (voice` and listed under "Added by the voice trial page and by voice in a lesson" in `docs/fork/upstream.md`.
- **Tests:** `tests/voice-*.test.ts(x)` (blocks, board, choice, ear, hear, interpret-providers, interpret-route, lesson-call, lesson-route, live-call, live-core, no-interrupt, side, speak, teacher-note, trial-route, trial-ui, view-ui). Run one file at a time (`NODE_ENV=test npx tsx --test tests/<file>`).
- **History:** the ship entries are in `docs/fork/history/ship-log.md`; what was run and reviewed is in the plan's "Checked, and not" sections.
