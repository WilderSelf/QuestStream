# QuestStream

An Electron soundboard for tabletop games. `docs/plan.md` is the plan.

- Feature work lands by PR. A release does not: `npm run release -- 0.X.Y` commits, tags and pushes
  to `main`. Run it only when the owner asks for a release. Do not use `--no-push`, because the tag
  can then point at the wrong commit.
- To show a UI change, use the browser preview (`preview` in `.claude/launch.json`), which draws the
  real renderer with mock data. Do not draw mockups by hand.
- Do not use the owner's own library or settings in a test.
