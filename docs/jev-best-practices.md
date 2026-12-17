# JEV best practices

JEV is TypeSafe's family of decision models. Rally reaches it through
OpenRouter's Decisions API to decide addressing: whether each message in a
room expects the agent to act. JEV is most useful when an application can state
a small decision precisely: give it named state, ask one bounded question, and
make every answer mean something the code acts on.

This guide covers designing and measuring a JEV request. Its lessons come from
evaluations of the earlier product's addressing classifier and semantic trigger
gate. Those corpora, numbers and evaluation tools described the deleted product
and are in git history. They measured a different request from the one Rally
sends now, so read them as lessons, not as a baseline for today's classifier.

## What Rally sends today

`decideAddressing` in `packages/server/src/addressing.ts` makes one call to
`Upstream.decisions` (`packages/server/src/upstream.ts`, `POST /decisions`) for
all the trailing messages of a request, with one question per message:

- **Model.** The request's `addressing.model`, else the deployment's
  `decisionModel`, else `DEFAULT_DECISION_MODEL` (`typesafe/jev-1.14`). The
  model the response names is recorded on the addressing result.
- **State.** `agent_name`, `people`, `recent_messages` (the last
  `MAX_RECENT_MESSAGES` before the first message judged) and
  `messages_to_judge`, each message center-truncated to
  `MAX_RECENT_MESSAGE_CHARACTERS`.
- **Question.** "Who is expected to act on `messages_to_judge.message_N.text`
  now?", with a focus rule that limits context to resolving references, the
  addressee, or a continuation.
- **Answers.** `agent`, `people`, `both` and `unclear`, each one description
  string in `CRITERIA` with its includes and excludes. They carry over the
  meaning of the earlier product's four answers under names that do not mention
  Rally.
- **Mapping.** `agent` and `both` reply; `people` does not; `unclear` replies
  only when the item before the message is the agent's own output.
- **Fallback.** The code reads only the choice, not a confidence. A missing or
  refused answer counts as `agent`. A failed call makes every message `agent`,
  marks the result `fallback`, and logs `rally_addressing_fallback` with the
  error's name and the upstream's code. A failed decision means the agent
  replies, because an unwanted reply is seen at once and a missing one looks
  like a slow agent (PRD key design decision 16).

## Optimize the whole request

For JEV, "the prompt" is not one string. The application controls the whole
`state`, the questions, the answer names and criteria, and the model. Keep and
compare that whole request. A report that shows only the question text cannot
say whether a gain came from wording, better state, different answer names, or
more context.

## Start with the decision contract

Write the downstream action before the question. Answer four things:

1. What is being judged?
2. Which outcomes lead to different actions?
3. What evidence separates adjacent outcomes?
4. What happens when the answer is missing or unsure?

If two answers lead to the same action, merge them. If one answer can lead to
two incompatible actions, split it. Do not ask JEV to discover the product
policy: write the policy into the question and criteria. Addressing asks who
should act now, so its answers name actors, not `yes` and `no`.

## Choose the right primitive

Use **Choice** when the application needs one member of a closed set and each
member means something different. It is the default for routing, policy,
intent and ownership.

Use **Noul** only when the product needs a scalar degree of one concept. It is
a poor stand-in for a multi-class policy when the negative side merges several
different states. Addressing is not a degree of "agent work": people talking to
each other, a social reaction, real ambiguity, and work split between the agent
and a person are different policies.

**A yes-or-no decision is not automatically a Noul.** With a Choice the label
carries the decision, and a threshold below the answer's own confidence changes
little. With a Noul the scalar *is* the decision, so its threshold curve has a
peak and then a cliff, and a later edit "towards safety" can cost a large share
of recall. Prefer the primitive whose failure you will notice.

Do not split one coupled decision into independent questions without evidence.
Two questions ("should the agent act?" and "should people act?") lose the
boundary one Choice expresses, and their answers can combine into a joint
answer that makes no sense.

## Model the state explicitly

JEV does best when the request names the state it reasons over. Prefer a small
object with stable, meaningful fields over a prose transcript.

- Put the subject of the decision in its own field. Addressing puts each
  message to judge under `messages_to_judge`, apart from `recent_messages`.
- Separate the input being judged, application facts, and history, so the
  question can say how each may be used.
- Derive structural facts in code when the application knows them better than
  the model does.
- Name fields for meaning, not storage: `people`, not `participant_rows`.
- Include only fields that can change the answer. Each extra field is one more
  signal the model may over-weight.
- Keep the shape the same in evaluation and production. A comparison is invalid
  if one candidate also gets better state.

Keep the source text when wording matters. Derived fields add to it; they do
not replace it.

## Write Choice questions for boundaries

A strong Choice has a **question** (the one decision), a **focus** (what to
judge and the narrow role of context), and an instruction to pick one. Each
answer then carries its meaning, what it includes, and the nearest cases it
excludes. OpenRouter's Decisions API takes each criterion as one string, so
`CRITERIA` writes the three parts as "Includes:" and "Excludes:" sentences.

Spend the words at the boundaries, not on easy examples. The line between
`agent` and `both` is that doing work about, for, or involving a person does not
give that person an action of their own. That exclusion prevents a common false
`both`.

Keep criteria symmetric. If one answer lists acknowledgements and FYIs as
negative evidence, the competing answer claims them positively, as `people`
does.

Keep the catch-all narrow. `unclear` means the actor cannot be determined
(gibberish, an unresolvable fragment, conflicting evidence). It does not mean
the model feels unsure.

## Optimize by ablation, not accumulation

Change one idea at a time and keep every candidate's exact request.

1. Freeze the task definition and the label mapping.
2. Keep a corpus shaped like production, with repeats where frequency matters.
3. Split development from holdout, deterministically, before tuning.
4. Establish the smallest reasonable baseline, and keep a compact candidate in
   every comparison.
5. Make one change: state shape, answer names, boundary wording, context, or
   decomposition.
6. Read the confusion matrix and the individual regressions, not only the
   aggregate.
7. Keep changes that fix a recurring class of error, not one memorable row.
8. Run the winner once on untouched holdout, then repeat the identical request.
9. Choose the fallback policy only after the request is frozen.

**Repeats are not free.** Some decisions reproduce exactly on a repeat; others
move by more than most of the differences a round of tuning produces. Measure
that floor first by repeating the baseline. **A difference smaller than a
candidate's own spread across its repeats is not a difference.**

## Build ground truth that can disagree with production

A historical production answer is a regression label, not the correct answer.
Keep it to see whether behavior changed, and add an independent judgment for
correctness. Keep the two distinguishable.

Record for each case: the raw input and structured state, the exact question
and criteria, the requested and returned model, the answer and any confidence,
latency and token usage, the production and independent labels, and whether it
was excluded and why.

Keep duplicates when measuring expected production behavior; dedupe only for a
separate diagnostic view. Check class support: a strong aggregate says nothing
about a class with one or two cases. Add targeted cases before changing a
sparse class's boundary.

## Score the decision, not the label

A correct answer the gate then discards is a miss in production, and accuracy
cannot see that. Write the cost of each error before ranking anything.

- **The direction of the asymmetry is the product's.** Ask what sits behind the
  gate before pricing its errors. Addressing's fallback is to reply, because
  the product chose an unwanted reply over a missing one.
- **Derive the decision rule from the costs.** With `p` the chance the positive
  answer is right and `c`, `f`, `m` the weights on a correct decision, a false
  positive and a miss, acting beats not acting when
  `p > (c − f) / (2c − f − m)`. A reported confidence is not `p` and is usually
  not calibrated, so the operating point still comes from a sweep; the derived
  number says which way a sweep result can be trusted.
- **Sweep through one implementation of the gate's rule.** Two copies of the
  rule in one sweep will disagree, and the table will look plausible.
- **Keep per-case answers**, so a stored run can be re-scored under new costs
  without calling the provider again.

Asking the negative question ("should this be ignored?") to change which way
uncertainty falls is worth trying. It was tried, and it made the model worse at
the discrimination itself, not only at the threshold.

## Calibrate confidence before using it

The shipped addressing call does not threshold on confidence. If a future gate
does:

- Measure accuracy by confidence bin, coverage and accuracy at each threshold,
  mean confidence on correct and incorrect cases, and per-class behavior.
- State the threshold's equality exactly (`>` or `>=`) and test the boundary.
- Choose the threshold against product cost and the latency of whatever handles
  the cases below it, not the accuracy maximum.

## Measure latency end to end

The caller pays end-to-end latency, not the provider's evaluation time. Record
both. Report p50, p75, p90 and p95; keep the maximum as diagnostic evidence
only; count first-attempt failures and recovered retries separately. Run
provider comparisons one at a time unless concurrency is the subject.

## Treat the fallback as part of the decision

- Evaluate a fallback on the cases it will receive, not the full corpus.
- Keep malformed output, HTTP failure, and a missing answer distinct in the
  logs, even when they reach the same fallback.
- Decide once who retries. A retry inside the client and another around the
  call multiply calls and latency.
- Keep the caller's cancellation distinct from any deadline the call owns:
  cancellation stops the work; a deadline allows the fallback. The decisions
  call has no deadline of its own today, and adding one is a limit whose number
  is the team's ([`adding-security-defensive-and-other-limits.md`](adding-security-defensive-and-other-limits.md)).
- Keep the JEV request fixed while choosing a fallback, or the population it
  serves moves.

## Production integration

Check the response before mapping it to a product decision, and name the field
that failed without logging its value. Record the model the response names,
because an alias can move while the code does not. Never log the API key or
copy a provider's response body into an error message: the request and response
can carry what people said.

Report provider success apart from agreement. A candidate that is right on 99
completed calls and fails the hundredth is not 100% accurate end to end.

## Common failure patterns

- **Vague labels.** `yes` and `no` put all the meaning in the question.
- **Context without a focus rule.** History starts competing with the message
  being judged.
- **Examples without exclusions.** The center of each class is clear and the
  boundaries are not.
- **An overloaded catch-all.** Low confidence is treated as an outcome.
- **Independent questions for coupled outcomes.**
- **Prompt accumulation.** Each failure adds a sentence until the criteria
  contradict each other. Cluster errors and replace a boundary rule instead.
- **Tuning on production labels alone.** The new request is rewarded for
  repeating old mistakes.
- **Changing the request and the fallback together.**

## Deciding what should be a JEV request

A decision is a candidate when all five hold:

1. **One bounded question.** The answer is one of a closed set, or one scalar.
2. **Outcomes lead to different actions**, and the cost of confusing two of them
   fits in a sentence.
3. **The state can be named** in a small object the application already has.
4. **The current path has a problem.** It spends a large generative call on a
   coarse gate, it has no confidence signal, it reads a self-reported one, or
   the decision is not being made at all.
5. **There is a way to be wrong we would notice**: a corpus that could disagree
   with what ships.

A decision that fails (3) is not a JEV decision. One that fails (4) is working;
leave it alone. One that fails (5) can be built, but the first version is a
guess and must be easy to reverse.

Some decisions look like candidates and are not:

- **A confidence field on a generative call.** A number a model reports about
  its own answer is not a provider-computed confidence over a closed set. It is
  not a cheap first version of one.
- **A deterministic filter.** A rule that is total and fails closed belongs
  before a classifier, never replaced by one: it keeps the classifier's
  population small and its state nameable.
- **Facts the code already knows.** Whether arguments match a schema, a file's
  type, a token count, a clock, who is authorized. Asking a model replaces a
  fact with an opinion.

## Adding another classifier

1. Write the downstream action and the cost of each error first.
2. Build the corpus, split development from holdout before tuning, and keep
   production and independent labels apart.
3. Ablate one idea at a time, keeping each candidate's whole request.
4. Choose the fallback after the request is frozen, and test its boundary.
5. Keep corpora that hold what people said out of git. Commit only synthetic
   fixtures and content-free aggregates, tied to the corpus hash.
6. Log one outcome per call, naming which path answered (model or fallback).
7. Record the *why* in the changelog of the document that owns the mechanism.

The question and its answers are a prompt, held to
[`writing-prompts.md`](writing-prompts.md#classifier-prompts).
