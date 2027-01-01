import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMermaidPlan } from "../src/agent/tools/mermaid-plan.ts";
import {
	adjacentTopicUnits,
	buildPedagogicalHandoffBrief,
	buildSessionTree,
	compactionCountOf,
	createTree,
	deriveTopicUnitStatuses,
	insertSplitContinuationUnit,
	isChatTopicLink,
	isTopicMeta,
	newAnswerResult,
	newCompactionMarker,
	newPlanBlockMessage,
	newUserMessage,
	nextReadyTopicUnits,
	planTreeToMermaid,
	sideChatLessonDocument,
	splitRemainingPlanTree,
	topicSplitPreview,
	topologicalUnitOrder,
	unitOrderMap,
	type ChatRecord,
	type LhMessage,
	type PlanTree,
	type QuestionAnswerData,
	type SourceFolder,
	type SourceOrganization,
	type TopicMeta,
} from "../src/core/index.ts";

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistantQuiz(id: string, callId: string, nodeId: string, question: string, prose?: string): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: "toolUse",
		usage: ZERO_USAGE,
		content: [
			...(prose ? [{ type: "text" as const, text: prose }] : []),
			{
				type: "toolCall" as const,
				id: callId,
				name: "quiz",
				arguments: {
					nodeId,
					question,
					options: [{ label: "Yes" }, { label: "No" }],
					correctAnswer: "Yes",
					explanation: "Because of linearity.",
				},
			},
		],
		timestamp: 100,
	};
}

function makeAssistantText(id: string, text: string): LhMessage {
	return {
		id,
		role: "assistant",
		provider: "test",
		api: "faux",
		model: "test-model",
		stopReason: "stop",
		usage: ZERO_USAGE,
		content: [{ type: "text", text }],
		timestamp: 200,
	};
}

function makeQuizAnswer(
	callId: string,
	questionText: string,
	opts: { correct?: boolean; dontKnow?: boolean; dismissed?: boolean } = {},
): LhMessage {
	const answer: QuestionAnswerData = {
		kind: "quiz",
		tool: "quiz",
		questionText,
		options: [
			{ index: 0, label: "Yes" },
			{ index: 1, label: "No" },
		],
		dontKnow: opts.dontKnow ?? false,
		answers: opts.dontKnow ? [] : [{ index: opts.correct === false ? 1 : 0, label: opts.correct === false ? "No" : "Yes" }],
		...(opts.dontKnow ? {} : { correct: opts.correct ?? true, correctIndices: [0] }),
		...(opts.dismissed ? { dismissed: true } : {}),
		answeredAt: "2026-12-10T00:00:00.000Z",
	} as QuestionAnswerData;
	return newAnswerResult(callId, "quiz", answer);
}

describe("isTopicMeta and isChatTopicLink", () => {
	const validTree: PlanTree = {
		...createTree(
			[
				{ id: "limits", title: "Limits & Continuity", summary: "Foundations" },
				{ id: "derivatives", title: "Derivatives" },
			],
			[{ from: "limits", to: "derivatives" }],
		),
		version: 2,
	};

	const validTopic: TopicMeta = {
		tree: validTree,
		unitSessions: { limits: "chat_1", "retired-unit": "chat_old" },
		completedUnitIds: ["limits"],
		updatedAt: "2026-12-10T00:00:00.000Z",
	};

	it("accepts valid TopicMeta (including unitSessions keys surviving a tree rewrite)", () => {
		assert.equal(isTopicMeta(validTopic), true);
	});

	it("rejects malformed TopicMeta shapes and DAG invariant violations", () => {
		assert.equal(isTopicMeta(null), false);
		assert.equal(isTopicMeta([]), false);
		assert.equal(isTopicMeta({ ...validTopic, updatedAt: "  " }), false);
		assert.equal(isTopicMeta({ ...validTopic, tree: { ...validTree, nodes: [] } }), false);
		assert.equal(isTopicMeta({ ...validTopic, tree: { ...validTree, version: 0 } }), false);
		assert.equal(isTopicMeta({ ...validTopic, tree: { ...validTree, version: 1.5 } }), false);
		// Cycle a -> b -> a
		assert.equal(
			isTopicMeta({
				...validTopic,
				tree: {
					nodes: [
						{ id: "a", title: "A" },
						{ id: "b", title: "B" },
					],
					edges: [
						{ from: "a", to: "b" },
						{ from: "b", to: "a" },
					],
					version: 1,
				},
			}),
			false,
		);
		// Dangling edge
		assert.equal(
			isTopicMeta({
				...validTopic,
				tree: {
					nodes: [{ id: "a", title: "A" }],
					edges: [{ from: "a", to: "missing" }],
					version: 1,
				},
			}),
			false,
		);
		// Duplicate node ids
		assert.equal(
			isTopicMeta({
				...validTopic,
				tree: {
					nodes: [
						{ id: "a", title: "A1" },
						{ id: "a", title: "A2" },
					],
					edges: [],
					version: 1,
				},
			}),
			false,
		);
		assert.equal(isTopicMeta({ ...validTopic, unitSessions: { limits: "" } }), false);
		assert.equal(isTopicMeta({ ...validTopic, unitSessions: [] as unknown as Record<string, string> }), false);
		assert.equal(isTopicMeta({ ...validTopic, completedUnitIds: [""] }), false);
	});

	it("validates ChatTopicLink accurately", () => {
		assert.equal(isChatTopicLink({}), true);
		assert.equal(
			isChatTopicLink({
				folderId: "fold_1",
				unitId: "limits",
				order: 1,
				multiSession: true,
				handoffBrief: "## Prior unit",
				spawnMode: "unit",
				previousChatId: "chat_0",
			}),
			true,
		);
		assert.equal(isChatTopicLink({ spawnMode: "split", order: 3 }), true);
		assert.equal(isChatTopicLink(null), false);
		assert.equal(isChatTopicLink({ order: 0 }), false);
		assert.equal(isChatTopicLink({ order: 1.2 }), false);
		assert.equal(isChatTopicLink({ spawnMode: "invalid" }), false);
		assert.equal(isChatTopicLink({ folderId: "" }), false);
		assert.equal(isChatTopicLink({ multiSession: "yes" }), false);
	});
});

describe("topologicalUnitOrder, unitOrderMap, statuses, ready & adjacent units", () => {
	// Diamond + side branch:
	//   intro -> branch-a -> synthesis
	//   intro -> branch-b -> synthesis
	//   side-root (independent root declared last)
	const diamondTree = createTree(
		[
			{ id: "intro", title: "1. Introduction" },
			{ id: "branch-b", title: "2. Branch B (declared first)" },
			{ id: "branch-a", title: "3. Branch A (declared second)" },
			{ id: "synthesis", title: "4. Synthesis" },
			{ id: "side-root", title: "5. Side Root" },
		],
		[
			{ from: "intro", to: "branch-a" },
			{ from: "intro", to: "branch-b" },
			{ from: "branch-a", to: "synthesis" },
			{ from: "branch-b", to: "synthesis" },
		],
	);

	it("sorts branching and diamond DAGs deterministically using declaration order as tie-breaker", () => {
		assert.deepEqual(topologicalUnitOrder(diamondTree), [
			"intro",
			"branch-b",
			"branch-a",
			"synthesis",
			"side-root",
		]);
		const orderMap = unitOrderMap(diamondTree);
		assert.deepEqual([...orderMap.entries()], [
			["intro", 1],
			["branch-b", 2],
			["branch-a", 3],
			["synthesis", 4],
			["side-root", 5],
		]);
	});

	it("derives unit statuses, ready units (prioritizing direct dependents), and 1..N adjacent units", () => {
		const topic: TopicMeta = {
			tree: diamondTree,
			unitSessions: {
				intro: "chat_intro",
				"branch-b": "chat_b",
			},
			completedUnitIds: ["intro"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};

		const statuses = deriveTopicUnitStatuses(topic, "chat_b");
		assert.equal(statuses.currentUnitId, "branch-b");
		assert.equal(statuses.statusOf("intro"), "visited");
		assert.equal(statuses.statusOf("branch-b"), "current");
		assert.equal(statuses.statusOf("branch-a"), "upcoming");
		assert.equal(statuses.statusOf("synthesis"), "upcoming");

		// Ready after intro: branch-b and branch-a are direct dependents of intro, side-root is also ready;
		// synthesis is NOT ready because neither branch-a nor branch-b is completed yet.
		const readyFromIntro = nextReadyTopicUnits(topic, "intro");
		assert.deepEqual(readyFromIntro, [
			{ unitId: "branch-b", title: "2. Branch B (declared first)", order: 2, chatId: "chat_b" },
			{ unitId: "branch-a", title: "3. Branch A (declared second)", order: 3 },
			{ unitId: "side-root", title: "5. Side Root", order: 5 },
		]);

		// If side-root were declared first in nodes, fromUnitId = "intro" still puts direct dependents first!
		const sideFirstTree = createTree(
			[
				{ id: "side-root", title: "Side Root" },
				{ id: "intro", title: "Intro" },
				{ id: "dep", title: "Dependent" },
			],
			[{ from: "intro", to: "dep" }],
		);
		const sideFirstTopic: TopicMeta = {
			tree: sideFirstTree,
			unitSessions: { intro: "chat_intro" },
			completedUnitIds: ["intro"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		assert.deepEqual(
			nextReadyTopicUnits(sideFirstTopic, "intro").map((u) => u.unitId),
			["dep", "side-root"],
		);

		// Completing branch-b and branch-a unlocks synthesis
		const unlocked: TopicMeta = {
			...topic,
			completedUnitIds: ["intro", "branch-b", "branch-a"],
		};
		assert.deepEqual(
			nextReadyTopicUnits(unlocked, "branch-a").map((u) => u.unitId),
			["synthesis", "side-root"],
		);

		// Adjacent units around intro (first), branch-b (middle), and side-root (last)
		const adjFirst = adjacentTopicUnits(topic, "intro");
		assert.equal(adjFirst.index, 1);
		assert.equal(adjFirst.total, 5);
		assert.equal(adjFirst.prev, null);
		assert.deepEqual(adjFirst.next, {
			unitId: "branch-b",
			title: "2. Branch B (declared first)",
			order: 2,
			chatId: "chat_b",
		});

		const adjMid = adjacentTopicUnits(topic, "branch-b");
		assert.equal(adjMid.index, 2);
		assert.equal(adjMid.prev?.unitId, "intro");
		assert.equal(adjMid.prev?.chatId, "chat_intro");
		assert.equal(adjMid.next?.unitId, "branch-a");
		assert.equal(adjMid.next?.chatId, undefined);

		const adjLast = adjacentTopicUnits(topic, "side-root");
		assert.equal(adjLast.index, 5);
		assert.equal(adjLast.prev?.unitId, "synthesis");
		assert.equal(adjLast.next, null);
	});
});

describe("compactionCountOf and planTreeToMermaid", () => {
	it("counts only customType === 'compaction' markers", () => {
		const m1 = newUserMessage("Start");
		const pb = newPlanBlockMessage("call_p1", {});
		const c1 = newCompactionMarker("Summary 1", { firstKeptMessageId: m1.id, tokensBefore: 100_000, at: "2026-12-10T00:00:00Z" });
		const c2 = newCompactionMarker("Summary 2", { firstKeptMessageId: m1.id, tokensBefore: 150_000, at: "2026-12-10T01:00:00Z" });
		assert.equal(compactionCountOf([]), 0);
		assert.equal(compactionCountOf([m1, pb]), 0);
		assert.equal(compactionCountOf([m1, pb, c1, c2]), 2);
	});

	it("serializes PlanTree to Mermaid and round-trips through parseMermaidPlan (including bracket/arrow sanitization)", () => {
		const tree = createTree(
			[
				{ id: "vec-spaces", title: "Vector Spaces" },
				{ id: "linear_maps", title: "Linear Maps [R^n --> R^m]" },
				{ id: "eigen", title: "Eigenvalues & Eigenvectors" },
			],
			[
				{ from: "vec-spaces", to: "linear_maps" },
				{ from: "linear_maps", to: "eigen" },
			],
		);
		const mermaid = planTreeToMermaid(tree);
		const parsed = parseMermaidPlan(mermaid);
		assert.equal(parsed.ok, true, parsed.problems.join("\n"));
		assert.deepEqual(
			parsed.plan?.nodes.map((n) => n.id),
			["vec-spaces", "linear_maps", "eigen"],
		);
		assert.equal(parsed.plan?.nodes[0]?.title, "Vector Spaces");
		assert.equal(parsed.plan?.nodes[1]?.title, "Linear Maps (R^n → R^m)");
		assert.deepEqual(parsed.plan?.edges, tree.edges);
	});
});

describe("topicSplitPreview, splitRemainingPlanTree, and insertSplitContinuationUnit", () => {
	const diamondPlan = createTree(
		[
			{ id: "n1", title: "Node 1" },
			{ id: "n2", title: "Node 2" },
			{ id: "n3", title: "Node 3" },
			{ id: "n4", title: "Node 4" },
		],
		[
			{ from: "n1", to: "n2" },
			{ from: "n1", to: "n3" },
			{ from: "n2", to: "n4" },
			{ from: "n3", to: "n4" },
		],
	);

	it("blocks splitting before teaching starts, on <2 node plans, or while a check is open", () => {
		assert.equal(splitRemainingPlanTree(undefined, []), null);
		assert.ok(topicSplitPreview(undefined, []).reason);
		assert.equal(splitRemainingPlanTree(createTree([{ id: "only", title: "Only" }], []), []), null);
		assert.ok(topicSplitPreview(createTree([{ id: "only", title: "Only" }], []), []).reason);

		const noWork = topicSplitPreview(diamondPlan, [newUserMessage("Teach me")]);
		assert.equal(noWork.split, null);
		assert.equal(noWork.reason, "Cover at least one step first.");

		// No first-node fallback: an unanswered check on n1 blocks splitting instead of marking n1 complete.
		const onFirstUnanswered: LhMessage[] = [makeAssistantQuiz("a1", "q1", "n1", "Check n1?")];
		const firstBlocked = topicSplitPreview(diamondPlan, onFirstUnanswered);
		assert.equal(firstBlocked.split, null);
		assert.equal(firstBlocked.reason, "Finish this check first.");
		assert.equal(splitRemainingPlanTree(diamondPlan, onFirstUnanswered), null);

		// Answered check on n1 with no feedback yet is not covered.
		const answeredNoFeedback: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?"),
		];
		const noFeedbackBlocked = topicSplitPreview(diamondPlan, answeredNoFeedback);
		assert.equal(noFeedbackBlocked.split, null);
		assert.equal(noFeedbackBlocked.reason, "Cover at least one step first.");

		// Covered n1, then open check on n2 blocks splitting until resolved.
		const onSecondUnanswered: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?"),
			makeAssistantText("fb1", "Good work on n1."),
			makeAssistantQuiz("a2", "q2", "n2", "Check n2?"),
		];
		const secondBlocked = topicSplitPreview(diamondPlan, onSecondUnanswered);
		assert.equal(secondBlocked.split, null);
		assert.equal(secondBlocked.reason, "Finish this check first.");
	});

	it("splits at covered steps (including covered after missed check + feedback) and carries prediction-only steps forward", () => {
		const n1CoveredN2Predicted: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?", { correct: false }),
			makeAssistantText("fb1", "Explained the miss on n1."),
			{
				id: "a2",
				role: "assistant",
				provider: "test",
				api: "faux",
				model: "test-model",
				stopReason: "toolUse",
				usage: ZERO_USAGE,
				content: [
					{
						type: "toolCall",
						id: "p2",
						name: "quiz",
						arguments: {
							type: "predict",
							nodeId: "n2",
							question: "Predict n2?",
							options: [{ label: "Yes" }, { label: "No" }],
							correctAnswer: "Yes",
							explanation: "Reason.",
						},
					},
				],
				timestamp: 100,
			},
			makeQuizAnswer("p2", "Predict n2?", { dontKnow: true }),
			makeAssistantText("t2", "Let's pause before teaching n2."),
		];
		const preview = topicSplitPreview(diamondPlan, n1CoveredN2Predicted);
		assert.equal(preview.reason, undefined);
		assert.ok(preview.split);
		assert.equal(preview.split.keptTree.version, diamondPlan.version + 1);
		assert.equal(preview.split.remainingTree.version, 1);
		assert.deepEqual(preview.split.keptTree.nodes.map((n) => n.id), ["n1"]);
		assert.deepEqual(preview.split.remainingTree.nodes.map((n) => n.id), ["n2", "n3", "n4"]);
		assert.deepEqual(preview.split.remainingTree.edges, [
			{ from: "n2", to: "n4" },
			{ from: "n3", to: "n4" },
		]);

		const onSecondCovered: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Check n1?"),
			makeQuizAnswer("q1", "Check n1?"),
			makeAssistantText("fb1", "Done with n1."),
			makeAssistantQuiz("a2", "q2", "n2", "Check n2?"),
			makeQuizAnswer("q2", "Check n2?"),
			makeAssistantText("fb2", "Well done on n2."),
		];
		const split = splitRemainingPlanTree(diamondPlan, onSecondCovered);
		assert.ok(split);
		assert.deepEqual(split.keptTree.nodes.map((n) => n.id), ["n1", "n2"]);
		assert.deepEqual(split.keptTree.edges, [{ from: "n1", to: "n2" }]);
		assert.deepEqual(split.remainingTree.nodes.map((n) => n.id), ["n3", "n4"]);
		assert.deepEqual(split.remainingTree.edges, [{ from: "n3", to: "n4" }]);
	});

	it("blocks non-closed prerequisite cuts and orders the first remaining prerequisite-ready step first", () => {
		// Non-closed cut: n2 covered while prerequisite n1 is uncovered.
		const nonClosed: LhMessage[] = [
			makeAssistantQuiz("a2", "q2", "n2", "Check n2?"),
			makeQuizAnswer("q2", "Check n2?"),
			makeAssistantText("fb2", "Covered n2 out of order."),
		];
		const nonClosedPreview = topicSplitPreview(diamondPlan, nonClosed);
		assert.equal(nonClosedPreview.split, null);
		assert.equal(nonClosedPreview.reason, "Finish earlier prerequisites first.");

		// Remaining ordering: declared [intro, application, foundation] with intro -> foundation -> application.
		const unorderedPlan = createTree(
			[
				{ id: "intro", title: "Intro" },
				{ id: "application", title: "Application" },
				{ id: "foundation", title: "Foundation" },
			],
			[
				{ from: "intro", to: "foundation" },
				{ from: "foundation", to: "application" },
			],
		);
		const introCovered: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "intro", "Check intro?"),
			makeQuizAnswer("q1", "Check intro?"),
			makeAssistantText("fb1", "Intro complete."),
		];
		const ordered = topicSplitPreview(unorderedPlan, introCovered);
		assert.ok(ordered.split);
		assert.deepEqual(
			ordered.split.remainingTree.nodes.map((n) => n.id),
			["foundation", "application"],
		);
	});

	it("blocks when 0 nodes remain after all nodes are covered", () => {
		const allCovered: LhMessage[] = [
			makeAssistantQuiz("a1", "q1", "n1", "Q1"),
			makeQuizAnswer("q1", "Q1"),
			makeAssistantQuiz("a2", "q2", "n2", "Q2"),
			makeQuizAnswer("q2", "Q2"),
			makeAssistantQuiz("a3", "q3", "n3", "Q3"),
			makeQuizAnswer("q3", "Q3"),
			makeAssistantQuiz("a4", "q4", "n4", "Q4"),
			makeQuizAnswer("q4", "Q4"),
			makeAssistantText("fb_all", "All steps explained."),
		];
		const preview = topicSplitPreview(diamondPlan, allCovered);
		assert.equal(preview.split, null);
		assert.equal(preview.reason, "All lesson steps are already covered.");
		assert.equal(splitRemainingPlanTree(diamondPlan, allCovered), null);
	});

	it("inserts -part-2 and -part-3 continuation units and fixes standalone part-2 -> part-3 naming with sound rewiring", () => {
		const baseTopic: TopicMeta = {
			tree: createTree(
				[
					{ id: "fourier", title: "Fourier Series" },
					{ id: "pde", title: "Heat Equation" },
				],
				[{ from: "fourier", to: "pde" }],
			),
			unitSessions: { fourier: "chat_1" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};

		const split2 = insertSplitContinuationUnit(
			baseTopic,
			"fourier",
			"Fourier Series",
			"chat_2",
			"2026-12-10T01:00:00.000Z",
		);
		assert.equal(split2.newUnitId, "fourier-part-2");
		assert.equal(split2.newUnitTitle, "Fourier Series (Part 2)");
		assert.equal(isTopicMeta(split2.topic), true);
		assert.deepEqual(split2.topic.tree.nodes.map((n) => [n.id, n.title]), [
			["fourier", "Fourier Series"],
			["fourier-part-2", "Fourier Series (Part 2)"],
			["pde", "Heat Equation"],
		]);
		assert.deepEqual(split2.topic.tree.edges, [
			{ from: "fourier", to: "fourier-part-2" },
			{ from: "fourier-part-2", to: "pde" },
		]);
		assert.deepEqual(split2.topic.completedUnitIds, ["fourier"]);
		assert.equal(split2.topic.unitSessions["fourier-part-2"], "chat_2");

		// Splitting Part 2 again yields Part 3 (never -part-2-part-2!)
		const split3 = insertSplitContinuationUnit(
			split2.topic,
			"fourier-part-2",
			"Fourier Series (Part 2)",
			"chat_3",
			"2026-12-10T02:00:00.000Z",
		);
		assert.equal(split3.newUnitId, "fourier-part-3");
		assert.equal(split3.newUnitTitle, "Fourier Series (Part 3)");
		assert.equal(isTopicMeta(split3.topic), true);
		assert.deepEqual(split3.topic.tree.edges, [
			{ from: "fourier", to: "fourier-part-2" },
			{ from: "fourier-part-2", to: "fourier-part-3" },
			{ from: "fourier-part-3", to: "pde" },
		]);
		assert.deepEqual(split3.topic.completedUnitIds, ["fourier", "fourier-part-2"]);
		assert.equal(split3.topic.unitSessions["fourier-part-3"], "chat_3");

		// Standalone split topic: part-1 -> part-2 -> part-3 (never part-2-part-2 / duplicate "(Part 2)")
		const standaloneTopic: TopicMeta = {
			tree: createTree(
				[
					{ id: "part-1", title: "Calculus (Part 1)" },
					{ id: "part-2", title: "Calculus (Part 2)" },
				],
				[{ from: "part-1", to: "part-2" }],
			),
			unitSessions: { "part-1": "s1", "part-2": "s2" },
			completedUnitIds: ["part-1"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		const standalone3 = insertSplitContinuationUnit(
			standaloneTopic,
			"part-2",
			"Calculus (Part 2)",
			"s3",
			"2026-12-10T03:00:00.000Z",
		);
		assert.equal(standalone3.newUnitId, "part-3");
		assert.equal(standalone3.newUnitTitle, "Calculus (Part 3)");
		assert.equal(isTopicMeta(standalone3.topic), true);
		assert.deepEqual(standalone3.topic.tree.edges, [
			{ from: "part-1", to: "part-2" },
			{ from: "part-2", to: "part-3" },
		]);

		// Legacy corrupted standalone part-2-part-2 also recovers to part-3
		const legacyStandalone: TopicMeta = {
			tree: createTree(
				[
					{ id: "part-1", title: "Calculus (Part 1)" },
					{ id: "part-2", title: "Calculus (Part 2)" },
					{ id: "part-2-part-2", title: "Calculus (Part 2)" },
				],
				[
					{ from: "part-1", to: "part-2" },
					{ from: "part-2", to: "part-2-part-2" },
				],
			),
			unitSessions: { "part-1": "s1", "part-2": "s2", "part-2-part-2": "s2b" },
			completedUnitIds: ["part-1", "part-2"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		const legacyNext = insertSplitContinuationUnit(
			legacyStandalone,
			"part-2-part-2",
			"Calculus (Part 2)",
			"s3",
			"2026-12-10T04:00:00.000Z",
		);
		assert.equal(legacyNext.newUnitId, "part-3");
		assert.equal(legacyNext.newUnitTitle, "Calculus (Part 3)");
		assert.equal(isTopicMeta(legacyNext.topic), true);

		// Branching outgoing edges rewire once through the continuation unit without duplicate links
		const branchTopic: TopicMeta = {
			tree: createTree(
				[
					{ id: "root", title: "Root" },
					{ id: "left", title: "Left" },
					{ id: "right", title: "Right" },
				],
				[
					{ from: "root", to: "left" },
					{ from: "root", to: "right" },
				],
			),
			unitSessions: { root: "c_root" },
			completedUnitIds: [],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		const branchSplit = insertSplitContinuationUnit(branchTopic, "root", "Root", "c_root2");
		assert.equal(isTopicMeta(branchSplit.topic), true);
		assert.deepEqual(branchSplit.topic.tree.edges, [
			{ from: "root", to: "root-part-2" },
			{ from: "root-part-2", to: "left" },
			{ from: "root-part-2", to: "right" },
		]);
	});
});

describe("buildPedagogicalHandoffBrief and sideChatLessonDocument integration", () => {
	it("omits raw compaction summaries while returning bounded handoff fields", () => {
		const m1 = makeAssistantQuiz("a1", "q1", "n1", "Does lim_{x->0} sin(x)/x = 1?", "Define Sinc(x) = sin(x)/x for x != 0.");
		const r1 = makeQuizAnswer("q1", "Does lim_{x->0} sin(x)/x = 1?", { correct: true });
		const fb1 = makeAssistantText("fb1", "Right — squeeze theorem gives limit 1.");
		const cutTarget = makeAssistantQuiz("a2", "q2", "n2", "Is |x| differentiable at 0?", "Now consider the absolute value corner at x = 0.");
		const r2 = makeQuizAnswer("q2", "Is |x| differentiable at 0?", { dontKnow: true });
		const fb2 = makeAssistantText("fb2", "Left and right slopes differ at x = 0.");
		const secretMarker = "INTERNAL_COMPACTION_MARKER_DO_NOT_LEAK";
		const comp = newCompactionMarker(secretMarker, {
			firstKeptMessageId: cutTarget.id,
			tokensBefore: 120_000,
			at: "2026-12-10T01:00:00.000Z",
		});

		const sourceRecord: ChatRecord = {
			id: "chat_1",
			title: "Limits",
			createdAt: "2026-12-10T00:00:00.000Z",
			updatedAt: "2026-12-10T01:00:00.000Z",
			tree: createTree(
				[
					{ id: "n1", title: "Squeeze Theorem" },
					{ id: "n2", title: "Corners & Cusps" },
				],
				[{ from: "n1", to: "n2" }],
			),
			messages: [m1, r1, fb1, cutTarget, r2, fb2, comp],
		};

		const { markdownBrief, assessment } = buildPedagogicalHandoffBrief({
			topicTitle: "Single-Variable Calculus",
			targetUnitTitle: "Differentiation Rules",
			targetMode: "unit",
			completedUnitTitles: ["Limits"],
			upcomingUnitTitles: ["Integration"],
			sourceRecords: [sourceRecord],
		});

		assert.ok(assessment.strands.length >= 1);
		assert.ok(!markdownBrief.includes(secretMarker), "raw compaction summary must not leak into markdownBrief");
		assert.ok(!JSON.stringify(assessment).includes(secretMarker), "raw compaction summary must not leak into assessment");

		const capped = buildPedagogicalHandoffBrief({
			topicTitle: "Single-Variable Calculus",
			targetUnitTitle: "Differentiation Rules (Part 2)",
			targetMode: "split",
			completedUnitTitles: ["Limits"],
			upcomingUnitTitles: [],
			sourceRecords: [sourceRecord],
			maxChars: 240,
		});
		assert.ok(capped.markdownBrief.length <= 240);
		assert.ok(!capped.markdownBrief.includes(secretMarker));
	});

	it("places topicHandoffBrief at the very top of sideChatLessonDocument before and after compaction", () => {
		const u1 = newUserMessage("Explain derivatives.");
		const a1 = makeAssistantText("a1", "The derivative measures instantaneous rate of change.");
		const u2 = newUserMessage("What about product rule?");
		const a2 = makeAssistantText("a2", "(fg)' = f'g + fg'.");

		const uncompactedDoc = sideChatLessonDocument([u1, a1, u2, a2], {
			topicHandoffBrief: "Unit 1 established epsilon-delta limits.",
		});
		assert.ok(uncompactedDoc.startsWith("### Earlier sessions in this topic\n\nUnit 1 established epsilon-delta limits."));
		assert.ok(uncompactedDoc.indexOf("### Earlier sessions in this topic") < uncompactedDoc.indexOf("### Learner"));

		const comp = newCompactionMarker("Private summary with hidden key", {
			firstKeptMessageId: u2.id,
			tokensBefore: 140_000,
			at: "2026-12-10T02:00:00.000Z",
		});
		const compactedDoc = sideChatLessonDocument([u1, a1, u2, a2, comp], {
			topicHandoffBrief: "Unit 1 established epsilon-delta limits.",
		});
		const topicIdx = compactedDoc.indexOf("### Earlier sessions in this topic");
		const historyIdx = compactedDoc.indexOf("### Earlier session history");
		const tailIdx = compactedDoc.indexOf("What about product rule?");
		assert.equal(topicIdx, 0);
		assert.ok(historyIdx > topicIdx, "compaction notice must follow the topic handoff brief");
		assert.ok(tailIdx > historyIdx, "retained tail must follow compaction notice");
	});
});

describe("buildSessionTree 1..N Topic folder ordering", () => {
	it("orders sessions inside a Topic folder 1..N by unitOrderMap, falling back to topicOrder, with subfolders above and unlinked sessions after by recency", () => {
		const topic: TopicMeta = {
			tree: createTree(
				[
					{ id: "u1", title: "Unit 1" },
					{ id: "u2", title: "Unit 2" },
					{ id: "u3", title: "Unit 3" },
					{ id: "u4", title: "Unit 4" },
				],
				[
					{ from: "u1", to: "u2" },
					{ from: "u2", to: "u3" },
					{ from: "u3", to: "u4" },
				],
			),
			// u1..u3 linked in unitSessions; u4 relies on session.topicOrder fallback
			unitSessions: { u1: "s_u1", u2: "s_u2", u3: "s_u3" },
			completedUnitIds: ["u1"],
			updatedAt: "2026-12-10T00:00:00.000Z",
		};
		const topicFolder: SourceFolder = {
			id: "f_topic",
			name: "Linear Algebra",
			parentId: null,
			createdAt: "2026-12-01T00:00:00.000Z",
			topic,
		};
		const subFolder: SourceFolder = {
			id: "f_sub",
			name: "Scratch",
			parentId: "f_topic",
			createdAt: "2026-12-01T00:00:00.000Z",
		};
		const org: SourceOrganization = {
			version: 1,
			folders: [topicFolder, subFolder],
			placements: {
				s_u1: { folderId: "f_topic" },
				s_u2: { folderId: "f_topic" },
				s_u3: { folderId: "f_topic" },
				s_u4: { folderId: "f_topic" },
				s_extra_old: { folderId: "f_topic" },
				s_extra_new: { folderId: "f_topic" },
			},
		};
		// Deliberately scramble updatedAt so u2 is newest and u1 is oldest
		const sessions = [
			{ id: "s_extra_old", title: "Extra Old", updatedAt: "2026-12-02T00:00:00.000Z" },
			{ id: "s_u3", title: "3. Eigenvalues", updatedAt: "2026-12-05T00:00:00.000Z", topicOrder: 3 },
			{ id: "s_u1", title: "1. Vectors", updatedAt: "2026-12-01T00:00:00.000Z", topicOrder: 1 },
			{ id: "s_extra_new", title: "Extra New", updatedAt: "2026-12-08T00:00:00.000Z" },
			{ id: "s_u4", title: "4. SVD", updatedAt: "2026-12-03T00:00:00.000Z", topicOrder: 4 },
			{ id: "s_u2", title: "2. Matrices", updatedAt: "2026-12-09T00:00:00.000Z", topicOrder: 2 },
		];

		const tree = buildSessionTree(sessions, org, { query: "" });
		assert.equal(tree.length, 1);
		const root = tree[0]!;
		assert.equal(root.type, "folder");
		assert.deepEqual(
			root.children.map((c) => (c.type === "folder" ? `folder:${c.folder.id}` : c.session.id)),
			["folder:f_sub", "s_u1", "s_u2", "s_u3", "s_u4", "s_extra_new", "s_extra_old"],
		);
	});
});
