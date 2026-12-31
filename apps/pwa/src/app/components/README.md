<!-- SPDX-License-Identifier: EUPL-1.2 -->

# Atomic Design for ASYS

Ref: [Atomic Design](https://atomicdesign.bradfrost.com)

The idea is to split components into five categories:

- Atoms (in `./atoms`)
- Molecules (in `./molecules`)
- Organisms (in `./organisms`)
- Templates (in `./templates`)
- Pages (in `../pages`)

The goal for this is to make the components more modular and reusable. This way, we can build more complex components by combining simpler ones.

Changes to common elements of the UI can be done in a single place, and it will reflect in all the components that use it.

The level of each component comes from the design system's level table (its README, section Atomic design). `node scripts/check-architecture.mts` checks the import rules below and runs in the `lint` CI job.

![Atomic Design example](https://atomicdesign.bradfrost.com/images/content/instagram-atomic.png)

## Atoms

Atoms are the foundational building blocks that comprise all our user interfaces. Elements that can’t be broken down any further without ceasing to be functional.

**Rule of Thumb**:

- Atoms must not import other atoms. The exceptions are the Icon and Count atoms, which an atom may hold as part of its label, as the design system builds Button from Icon and Count.
- An atom may be several files in one folder when together they are one design-system atom. The Input atom is `input.ts`, `input-box.ts` and `single-line.ts`.
- Atoms have no HTML file, and ideally only have a single line of HTML.
- Atoms may have a .css or .scss file for styling.
- Atoms should only interact through input and output bindings.
- Atoms should have very specific inputs, e.g. "taskTitle" instead of requesting the entire Task object.
- Atoms may perform logic on their input or output data.

## Molecules

Molecules are relatively simple groups of UI elements functioning together as a unit. For example, a form label, search input, and button can combine to create a search form molecule.

**Rule of Thumb**:

- Molecules may import atoms or other molecules.
- Molecules should only interact through input and output bindings.
- Molecules may request object inputs if the data is used in different Atoms.
- Molecules may perform logic on their input or output data.
- Molecules with template logic should be tested.

## Organisms

Organisms are relatively complex UI components composed of groups of molecules and/or atoms and/or other organisms. These organisms form distinct sections of an interface.

**Rule of Thumb**:

- Organisms may import atoms, molecules, or other organisms.
- Organisms should only interact through input and output bindings.
- Organisms may perform logic on their input or output data.
- Organisms with template logic should be tested.

## Templates

Templates are page-level objects that place components into a layout. Templates are usually specific to a particular page.

**Rule of Thumb**:

- Templates may import atoms, molecules, organisms.
- Templates should only interact through input and output bindings.
- Templates may perform logic on their input or output data.

## Pages

Pages are specific instances of templates that inject data and content into the template’s components.

**Rule of Thumb**:

- Pages may only import one template.
- Pages have no HTML file.
- Pages have no CSS file.
- Pages inject services and provide data to the template.

## Every level

- **Inputs and outputs.** Besides its input and output bindings, a component may take projected content and may expose public `focus…()` methods that move focus inside itself. It has no other imperative API, with one exception: a template may hand its page an element that the page animates or measures, because only a page may use `Motion` and `observeBlockSize` from `core/`. NowTemplate's `cardElement()` gives Now its card for the Done exit and rise, and TaskEditorTemplate's `barElement` and `footerElement` signals give the Task editor its sticky bar and footer.
- **Support code.** Helpers that several levels share, such as `activation.ts` and `field-control.ts`, live in `./support`. Every level may import them, and they import nothing from `components/`. A helper that one component owns stays in that component's folder.
- **Services.** No component injects a service from `core/`. The one exception is `organisms/swipe-actions`, which uses the `core/platform` seams `Motion`, `Haptics` and `theme`.
- **Upwards and sideways.** Nothing in `components/` imports from `pages/` or `layout/`.

## Departures from the design system

- **A template for every page.** Every page has a template of its own, also where the design system draws none (Recovered, the Areas list and editor, the auth screens, Capture, Settings and Account). Those templates follow what the screen shows, and the design system is left as it is (decided 2026-10-22).
- **SyncNote keeps its name.** It is the "Saved. Waiting for the server." note, which the design system's SaveStatus leaves to `reason` text; the Task editor's inline Saved status is the SaveStatus (decided 2026-10-25).

## The shell

`layout/` and `app.ts` hold the shell: the router outlet, the bottom nav, the Undo bar and quick add. They stay outside the levels for good (decided 2026-10-26). The shell persists across routes, provides `CommandAttempts`, `CaptureQueue`, `UndoWindow`, `DayPlanSaver` and `DayPlanDraft` to the signed-in screens, owns the focus rules, the capture flight and the view-transition anchors, and injects `Router` and `DataStore`, which no component does, and `Motion`, which only `swipe-actions` may. The design system's templates repeat the footer per screen, and doing that here would remount the nav and lose Undo on every navigation.

The shell may import `core/` and `components/` except `templates/`, and never `pages/`. Nothing in `components/` or `pages/` imports `layout/`. `scripts/check-architecture.mts` checks these rules.
