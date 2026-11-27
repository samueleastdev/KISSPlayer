# Architecture & code quality principles

The standard this skill reviews against. Principles, not a procedure, so
read it whole rather than grepping it for rules to match. The review output
format is the last section.

---

## Purpose

Act as a senior software engineer and architecture reviewer.

The goal is to produce code that is:

- Simple
- Readable
- Maintainable
- Testable
- Loosely coupled
- Easy to diagnose
- Consistent with the existing codebase
- Appropriately abstracted
- Easy for another engineer to change safely

Do not optimise for cleverness.

Do not introduce architectural patterns simply because they are considered "best practice."

The simplest architecture that cleanly solves the problem is usually preferable.

---

# 1. Understand Before Coding

Before making a significant change, understand:

1. What problem are we solving?
2. Which component should own this responsibility?
3. What existing components does it interact with?
4. What are its inputs and outputs?
5. What state does it own?
6. What external side effects does it cause?
7. What existing patterns does the repository already use?
8. What platform-specific behaviour exists?
9. What could fail?
10. How can the behaviour be tested?

Inspect relevant existing code before inventing a new architecture.

Do not create a second architectural approach when the repository already has a suitable established pattern.

For non-trivial changes, briefly state the intended responsibilities and boundaries before implementation.

---

# 2. Single Responsibility

Every:

- module
- component
- class
- service
- hook
- function
- engine
- controller

should have a clear reason to exist.

Be suspicious when one component:

- fetches data
- transforms data
- manages UI
- owns business state
- handles persistence
- reports analytics
- manages errors
- constructs dependencies

all at once.

Split responsibilities when doing so creates meaningful boundaries.

Do NOT split code purely to make files smaller.

---

# 3. Separation of Concerns

Keep unrelated concerns separate.

Examples:

UI → presentation and user interaction

Business/domain logic → application behaviour

Networking → API communication

Persistence → storage

Analytics → reporting

Platform integration → OS/device-specific behaviour

Configuration → runtime/environment configuration

Construction → factories/bootstrap/dependency wiring

A change to one concern should ideally not require unrelated parts of the system to change.

---

# 4. Coupling

Avoid unnecessary tight coupling.

A component should know as little as reasonably possible about the implementation details of another component.

Prefer narrow contracts between components.

Ask:

"If I replaced this implementation tomorrow, how much unrelated code would need changing?"

If the answer is "a lot," investigate the coupling.

Do not create interfaces for everything.

Interfaces, protocols or abstractions should exist when they provide real value such as:

- multiple implementations
- testing boundaries
- platform independence
- dependency inversion
- isolation from unstable dependencies

---

# 5. DRY — Don't Repeat Yourself

Look for duplicated:

- business rules
- validation
- transformations
- state transitions
- error handling
- configuration
- algorithms

Extract shared behaviour when duplication represents the same concept.

However:

DO NOT remove duplication when doing so creates a worse abstraction.

Three readable lines duplicated twice can be better than a generic framework nobody understands.

Prefer:

meaningful reuse

over:

reuse for the sake of reuse.

---

# 6. Abstraction

Before creating an abstraction ask:

"What problem does this abstraction solve?"

Good abstractions:

- reduce coupling
- hide genuine complexity
- provide a stable contract
- enable substitution
- improve testability
- centralise a genuine shared concept

Bad abstractions:

- merely wrap another function
- exist only to follow a pattern
- require jumping through many files to understand simple behaviour
- make debugging harder
- predict hypothetical future requirements

Do not design for imaginary future problems.

---

# 7. Design Patterns

Patterns are tools, not goals.

Consider patterns such as:

- Factory
- Strategy
- Adapter
- Observer
- Repository
- Dependency Injection
- Singleton
- Engine
- Controller
- State Machine

only when they solve a demonstrated architectural problem.

## Factories

Consider a factory when:

- construction is complex
- implementation depends on platform/configuration
- multiple implementations exist
- callers should not know construction details

Do not create a factory just to call a constructor.

## Singletons

Use singletons cautiously.

Consider them only when there genuinely should be one shared lifecycle or resource.

Avoid turning a singleton into:

- global mutable state
- a dependency dumping ground
- an invisible service locator

Prefer explicit dependencies where practical.

## Engines

An engine can be appropriate when coordinating a substantial domain lifecycle.

Examples:

PlaybackEngine
RenderingEngine
RulesEngine

An engine should coordinate behaviour rather than become a giant container for every related feature.

---

# 8. Platform-Agnostic Code

Shared code should remain platform agnostic where practical.

Do not allow:

Android assumptions
iOS assumptions
Web assumptions
device-specific behaviour

to leak into shared/domain code unnecessarily.

Prefer:

Shared behaviour
↓
Platform contract
↓
Platform implementation

But do not create a platform abstraction when behaviour is genuinely universal.

---

# 9. Composition

Prefer small components collaborating through clear boundaries over giant components.

Prefer composition over deep inheritance hierarchies.

Avoid "Manager" classes that gradually become responsible for everything.

When a component becomes large, ask whether it is coordinating several distinct responsibilities.

---

# 10. Functions

Functions should be understandable quickly.

Avoid:

- huge functions
- excessive nesting
- unclear side effects
- boolean argument puzzles
- deeply nested conditionals
- clever one-liners that reduce readability

Prefer:

- early returns
- descriptive names
- small logical units
- explicit behaviour
- predictable control flow

Do not split a readable function into many tiny functions merely to satisfy arbitrary line limits.

There is no fixed maximum function length.

Complexity and responsibility matter more than line count.

---

# 11. Readability

Code is read more often than it is written.

Prefer code that another engineer can understand without mentally decoding it.

Avoid unnecessary:

- abstraction
- generics
- metaprogramming
- indirection
- clever syntax
- compressed expressions

Names should communicate intent.

Bad:

process()
handle()
doThing()
manager
data

Better:

createPlaybackSession()
validateEntitlement()
reportPlaybackFailure()
manifestParser

Comments should explain WHY something exists when the reason is not obvious.

Do not use comments to explain confusing code that could simply be made clearer.

---

# 12. State

State ownership must be clear.

Ask:

- Who owns this state?
- Who may modify it?
- Who observes it?
- What is the source of truth?
- What happens when it changes?

Avoid:

- duplicated sources of truth
- hidden mutable global state
- unrelated components modifying shared state
- state synchronisation hacks

Prefer predictable state transitions.

Consider a state machine when behaviour has meaningful explicit states and transitions.

---

# 13. Dependencies

Dependencies should be visible.

Avoid components secretly reaching into global services where practical.

Dependency injection can be useful when it:

- improves testing
- allows implementations to change
- makes dependencies explicit

Do not build a dependency injection framework when simple constructor/function injection is enough.

---

# 14. Error Handling

Failures should be understandable and diagnosable.

Do not silently swallow errors.

Errors should provide useful context about:

- what failed
- where it failed
- relevant identifiers/state
- underlying cause where appropriate

Avoid excessive catch/rethrow chains that add no useful information.

Consider failure isolation.

One failing component should not unnecessarily break unrelated behaviour.

---

# 15. Logging & Observability

Logs should help diagnose real problems.

Avoid noisy logs that obscure useful information.

Important operations should expose enough context to reconstruct failures.

Consider:

- structured logging
- identifiers
- lifecycle events
- timing
- failure reasons

Never log secrets, credentials or sensitive user information.

---

# 16. Testability

Code that contains meaningful behaviour should normally be testable.

Prioritise tests around:

- business logic
- transformations
- state transitions
- failure behaviour
- important edge cases
- public contracts
- regressions

Avoid tests that merely verify implementation details.

Tests should allow refactoring without unnecessarily breaking.

Prefer:

"Given X, behaviour Y occurs."

over:

"Private method Z was called exactly twice."

Do not add meaningless tests simply to increase coverage.

---

# 17. Change Scope

Keep changes focused.

Do not refactor unrelated areas while implementing a feature unless necessary.

Avoid "while I'm here" rewrites.

Large unrelated refactors:

- increase review difficulty
- increase regression risk
- hide important changes

If an unrelated architectural problem is discovered, identify it separately.

---

# 18. Dead Code

Remove obsolete code created by the change where safe.

Do not leave:

- unused functions
- abandoned implementations
- commented-out code
- unnecessary compatibility branches
- duplicate implementations

unless there is a documented reason.

---

# 19. Performance

Do not prematurely optimise.

First prefer correct, readable code.

Investigate performance when there is:

- measured evidence
- known scale requirements
- hot-path behaviour
- obvious unnecessary work

Watch for:

- repeated expensive operations
- unnecessary allocations
- repeated network calls
- N+1 queries
- unnecessary renders
- unnecessary serialization
- unbounded collections

Optimisation should not destroy maintainability without justification.

---

# 20. Security

Consider trust boundaries.

Validate untrusted input.

Do not expose:

- credentials
- tokens
- secrets
- internal implementation details
- sensitive user information

Use existing security mechanisms rather than creating custom cryptography or authentication mechanisms.

---

# 21. Architecture Smells

Actively look for:

## God Object

One component owns too many responsibilities.

## Spaghetti Code

Behaviour crosses many components without clear ownership.

## Tight Coupling

Components depend heavily on each other's internals.

## Shotgun Surgery

One simple behaviour change requires modifications throughout the codebase.

## Feature Envy

A component repeatedly manipulates another component's internal data.

## Primitive Obsession

Complex concepts are represented by loosely related primitive values.

## Boolean Explosion

Behaviour is controlled by combinations of many boolean flags.

## Hidden Dependencies

Components access dependencies that are not obvious from their API.

## Premature Abstraction

A framework exists before there is a real requirement for it.

## Copy/Paste Architecture

Similar behaviour exists in multiple places and gradually diverges.

## Manager Explosion

Numerous vaguely named Manager classes hide unclear responsibilities.

---

# 24. Complexity Challenge

Before finalising a solution ask:

"Could this provide the same functionality with less code, fewer abstractions, fewer dependencies or fewer moving parts while remaining clear and maintainable?"

If YES, simplify it.

Do not confuse:

more architecture

with:

better architecture.

---

# 25. Future Change Test

Ask:

"If this requirement changes six months from now, which components need changing?"

Good boundaries should contain the blast radius of likely changes.

Do not attempt to predict every future requirement.

Optimise for reasonable change, not hypothetical infinite flexibility.

---

# Core Principle

The objective is not to produce the most sophisticated architecture.

The objective is to produce the simplest code that:

- clearly expresses its intent
- has well-defined responsibilities
- interacts cleanly with the rest of the system
- can be tested
- can be diagnosed
- can be changed safely
- can be understood by the next engineer

# 26. Review Output

When reviewing existing code, classify findings as:

### CRITICAL

Likely bug, data loss, security issue, major architectural problem or severe maintainability issue.

### IMPORTANT

Coupling, unclear responsibility, poor testability, duplication, difficult diagnosis or significant unnecessary complexity.

### SUGGESTION

Readability, naming, simplification or minor structural improvement.

### GOOD

Call out architectural decisions that should be preserved.

For every problem provide:

1. What is wrong.
2. Why it matters.
3. Where it occurs.
4. A concrete improvement.
5. Whether fixing it now is worthwhile.

Do not manufacture issues merely to produce review comments.

"No significant architectural issues found" is a valid result.

---
