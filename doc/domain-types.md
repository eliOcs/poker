# Domain Types

Make illegal states unrepresentable: encode domain rules in types so the checker
prevents invalid combinations. Inspired by Scott Wlaschin’s
[Domain Modeling Made Functional](https://store.pragprog.com/titles/swdddf/domain-modeling-made-functional/).

- **Use domain vocabulary.** Reuse `Rank`, `Suit`, `Card`, `HandClass`, and `Cents`
  where applicable. Use literal unions for finite choices; keep `string` for free text.
- **Model valid alternatives.** Use unions when states require different data.
  Make fields and map entries optional only when absence is valid.
- **Preserve guarantees.** Type function inputs, outputs, API contracts, and UI
  state. A workflow should accept the state it requires and return the state it produces.
- **Validate at boundaries.** Parse untrusted `unknown` values with a Zod schema
  and take the type from `z.output<typeof Schema>` rather than restating it.
  The server imports `zod/compile` before anything else, so every schema
  compiles to a faster parser on first use; the backend tests do the same.
  Checks that need domain data a schema cannot hold stay as code after the
  parse. Reject invalid input and default only what is omitted, unless losing
  the whole request costs more than its bad field, as with a sign-in's return
  path or the details of an error report.
  Prefer narrowing internally; assertions require an established guarantee.
  Never silence type errors with casts or defaults that hide invalid state.

For example, modeling an observed open as a discriminated union makes it
impossible to omit the opponent:

```javascript
/**
 * @typedef {'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB'} Position
 * @typedef {{kind: 'first-in'} | {kind: 'facing-open', opponent: Position}} Decision
 */
```

Keep it pragmatic: numeric aliases such as `Cents` document units but do not
check them. When two meanings share a primitive and mixing them is a real bug,
brand both, as `SeatIndex` (0-based, `game.seats`) and `SeatNumber` (1-based,
Open Hand History) do, and as durations do in `Ticks`, `Seconds` and `Minutes`:
the checker then rejects one where the other is expected and comparisons
between them, so every crossing goes through a named conversion.
A brand still widens to a plain `number`, so it protects only where both sides
are branded: lessons' `BigBlinds` keeps cents out of a big-blind amount and
`Percentage` keeps the bot engine's fractions out of a percentage, but nothing
stops either where a plain number or `Cents` is expected. Rules such as
frequency totals and card uniqueness still need runtime validation and behavior
tests.

Run `npm run typecheck` after contract changes. `noImplicitAny` leaves no
parameter untyped, but a helper that declares a plain `number` still widens a
brand.
