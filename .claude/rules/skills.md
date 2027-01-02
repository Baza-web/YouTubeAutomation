# Installed skills

Third-party skills picked for this project by the Skill Agent. Use each one when its moment comes, without being asked:

- `karpathy-guidelines`: before writing or changing code, to keep changes small, simple and checked.
- `diagnosing-bugs`: when something is broken, failing or slow: reproduce first, then fix.
- `security-audit`: for security questions and before shipping a change to login, roles, payments or customer data. Full audits only when asked: they start many agents.
- `postgres-best-practices`: when writing or reviewing queries, indexes or schema changes. The project's own migration steps still apply.
- `emil-design-eng`: when polishing interaction details and motion.
- `break-ui`: before calling a screen done: test it with long names, empty lists and huge numbers.
- `taste-copywriting`: when writing words customers will read: pages, buttons, errors, product text.

- This project's own CLAUDE.md, design system and skills win wherever they disagree with one of these.
- Do not edit these skill folders by hand, and do not install a skill straight from a link. New skills go through the
  Skill Agent (`agency-agents-by-BazaAuraLab/.claude/skills/skill-agent`), which scans them first.

# Checked outside services

Use these when a feature needs such data; do not add one just because it is listed. Call from the server, keep the last
good answer, and never send customer details beyond what the line below says.

- **pwned-passwords** (not tried yet: call it once before building on it): Tells if a new password is already in a known leak. Free, no key. On the server, hash it with SHA-1, send only the first 5 characters of the hash to `https://api.pwnedpasswords.com/range/{first5}` and compare the rest yourself. Never send the password or the full hash. If the service is down, let the person continue.
- **met-museum** (not tried yet: call it once before building on it): Photos of historic jewellery, gems and art for posts and videos. Free, no key. Use a picture only when `isPublicDomain` is true: then business use is free (CC0). Never present a museum piece as our product. Search `https://collectionapi.metmuseum.org/public/collection/v1/search?hasImages=true&q=sapphire`, then `/objects/{id}`.
