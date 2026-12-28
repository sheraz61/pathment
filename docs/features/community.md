# Community

**What it is:** a **scoped social feed** - posts, comments, reactions, kudos, and Q&A -
visible within the space you belong to: your **clan**, your **cohort**, your **program**, or
a **global** lounge. Plus moderation.

**Why it exists:** mentorship is social. Peers learn from each other, celebrate wins, ask
questions, and stay engaged - scoped so conversations are relevant and private to the right group.

## Data model
`CommunityPost` (authorId, toId? for kudos, type `kudos|win|question|discussion|resource|meme|standup`,
`scopeType clan|cohort|program|global`, scopeId, body, tags, attachments, mentionedUserIds,
resolved + acceptedCommentId for Q&A, pinned, helperId + helperAskedBy + helperAskedAt for somebody
a mentor asked to answer, roadmapTaskId for the step a question is about, promptUntil for a mentor's
question for the week). `CommunityComment` (threaded via parentId).
`CommunityReaction` (cheers/celebrate/helpful/insightful). `CommunityReport` (post/comment,
status open/reviewed/dismissed). See [DATABASE.md §12](../DATABASE.md). Migrations 032 and 180.

## Backend
- **`/api/community`** (auth; per-space access enforced by `communitySpaceService` from the user's memberships): `GET /spaces` (which spaces you can see), `/members`, `/people`, `/leaderboard`, `GET /feed`, `POST /upload`, posts CRUD (`GET /posts/:id` is one post, for a link to it) + `:id/pin` + `:id/react`, comments (`:id/comments`, `:id/accept` answer), `POST /reports`, and moderation `GET /reports` + `PATCH /reports/:id` (`community.moderate`).
- A member only ever reads/writes spaces they belong to (clan/cohort/program), plus the global lounge.

- **What a mentor needs to act on** (`communityPulseService`): `GET /pulse` returns `waiting` (open questions from the last 60 days, longest wait first), `people` (clan spaces only: what each person did this week, `quietDays` after a week of nothing, answers that worked this month) and `prompt` (the question for the week). `waiting` and `people` are empty for anybody who does not moderate the space.
- `GET /posts/:id/helpers` suggests who could answer, `POST /posts/:id/ask` asks one of them (`community_help_asked`). `GET /steps` lists the roadmap steps a member can attach to a question. Steps belong to a clan, so wider rooms get an empty list and refuse one on a post. `GET /feed?resolved=true` is the saved answers, and its `q` also searches the accepted reply.

## Frontend
- **Mentor:** `/mentor/community`. **Mentee:** `/mentee/community`. **Admin:** `/admin/moderation` (review reports). `?post=<id>` opens that post, which is what notifications link to.

## Role flows
- **Mentee / Mentor:** pick a space (clan / cohort / program / global) → post a win, ask a question, share a resource, give **kudos** to someone, react to others. For questions, the asker (or a mentor) can **accept** an answer.
- **Moderator / Admin:** anyone can **report** a post/comment; users with `community.moderate` review the report queue and resolve/dismiss.

## Rules & edge cases
- Visibility is **membership-derived** - you can't see another clan's clan-space.
- Q&A posts track `resolved` + an accepted comment.
- A question stops waiting for a mentor when a mentor of the space replies, when it is solved, or when somebody has been asked to help. If they have not replied after two days it comes back. A reply from another mentee does not take it off the list.
- One question for the week per space (`forWeek` on `POST /posts`, moderators only). A new one replaces the last, it reads as `pinned` for seven days, and unpinning ends it.
- Reporting is open to all; acting on reports needs `community.moderate` (super_admin, moderator, program_admin).

## Related
[Programs, Cohorts & Clans](./programs-cohorts-clans.md) (spaces) · [Gamification](./gamification.md) (kudos/engagement) · [Notifications & Email](./notifications-and-email.md) (mentions/replies/kudos - in-app)
