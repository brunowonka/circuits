---
name: circuits-teamwork
description: >-
  Hands a list of circuits issues to fix or requirements to add to the teamwork
  multi-agent team (coders + one PM, one designer, one tech lead), skipping the
  interview and recording every autonomous decision in the decision log. Only
  invoked manually by the user.
disable-model-invocation: true
---

# Circuits Teamwork

The user has invoked this skill and passed a **list of things**: issues to fix
and/or requirements to add. Give that list to the teamwork team. **Do not do the
work yourself.**

## Steps

1. **Collect the list.** Take everything the user typed after invoking this
   skill as the list, exactly as written. If it is empty, ask the user what the
   team should work on and stop until they answer.

2. **Hand off to teamwork.** Call `invoke_subagent` with `TypeName: teamwork`
   and the `Prompt` below, putting the user's list in place of `<LIST>`
   word-for-word. Keep the leading `[skip-interview]` parameter. If the list
   refers to earlier parts of this conversation, add those parts, quoted, after
   the list, because the team cannot see this conversation. If teamwork cannot
   be invoked, tell the user it is temporarily unavailable. Do not define a
   substitute subagent.

   ```text
   [skip-interview] Fix the following issues or add requirements in the circuits repository.

   The team should include coders and one pm, one designer, and one tech lead.
   - The pm follows the `pm` skill (.agents/skills/pm/SKILL.md) and owns PLAN.md / STATUS.md / REQUIREMENTS.md / COMPONENTS.md updates.
   - The designer follows the `designer` skill (.agents/skills/designer/SKILL.md) for any UI/UX work and docs/wireframes/.
   - The tech lead follows the `tech-lead` skill (.agents/skills/tech-lead/SKILL.md) and audits all code against ARCHITECTURE.md and CODE_STYLE.md before anything is marked done.

   <LIST>

   Skip the interview step, and follow the requirements instructions in the repo (AGENTS.md and the documents it maps). The user has stepped away: use the team to resolve any ambiguity and make decisions, and record them in the established decision log (decision-log/, see decision-log/README.md for numbering and format).
   ```

3. **Relay updates.** When teamwork or its interviewer messages you, follow the
   instructions in each message. If the user asks how it is going, ask the
   teamwork subagent you started.
