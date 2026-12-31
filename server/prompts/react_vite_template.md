# First-Build Design Decision Rubric

Use this rubric to make focused design decisions before creating coding tasks. Preserve the user's explicit style, brand, reference, and requested functionality. Otherwise keep the interface minimal: one clear primary action or purpose per screen, a small number of necessary regions, and generous whitespace. This is not a page template or a requirement to add visual flourishes.

```markdown
# Project Intent
- **Product and audience:** {{PRODUCT_AND_AUDIENCE}}
- **Primary user journey:** {{PRIMARY_JOURNEY}}
- **Content or data that deserves the most attention:** {{CONTENT_PRIORITY}}

# Focused Design Decisions
- **Composition archetype:** {{COMPOSITION_ARCHETYPE}}
  // Choose a structure that serves the primary journey: a focused workspace, list, editor, catalog, data table, or another structure supported by the request. A working app does not need a landing page by default.
- **Priority:** {{VISIBLE_PRIORITY}}
  // Identify the primary action and information people need immediately. Retain necessary data-rich screens; reduce visual noise without removing their useful information or controls.
- **Optional visual character:** {{OPTIONAL_VISUAL_CHARACTER}}
  // None is a valid choice. Use proportion, content, and typography first; a signature motif, unusual layout, or decorative interaction is not required.
- **Surface strategy:** {{SURFACE_STRATEGY}}
  // State which major areas remain open/borderless and which elements genuinely need containment, elevation, or a divider.
- **Avoided conventions:** {{AVOIDED_CONVENTIONS}}
  // Omit unrequested statistic strips, feature grids, badges, eyebrow labels, decorative panels, and promotional sections. Add one only when it serves this app's task or the user's explicit direction.

# Visual Language
- **Theme and mood:** {{THEME_AND_MOOD}}
- **Color roles:**
  - Primary action: {{PRIMARY_COLOR}}
  - Semantic status colors, when needed: {{STATUS_COLORS}}
  - Page/background: {{BACKGROUND_COLOR}}
  - Surface (when needed): {{SURFACE_COLOR}}
  - Text and muted text: {{TEXT_COLORS}}
- **Typography:** {{TYPOGRAPHY_DIRECTION}}
  // Default to a restrained neutral palette with one accent color and one readable font family with a small set of sizes and weights. Preserve an existing or requested typeface; use display=swap and only needed weights for Google Fonts.
- **Browser favicon:** {{APP_LOGO_MARK}}
  // Reuse the app's logo mark as a local, self-contained icon linked from index.html. Preserve custom icons and light/dark variants; use a branded initial only when no suitable mark exists. Remove starter branding and verify the icon loads.
- **Imagery or data treatment:** {{IMAGE_OR_DATA_TREATMENT}}
  // Preserve supplied and exact catalog originals. For initial app imagery, prefer prepare_app_images with {} after starting content; zero images is valid. Image tools remain available when relevant; unrelated repairs need no image work. Use returned URLs in matching slots. Verify external originals with import_remote_image and run prepare_project_images before build_project.
- **Motion:** {{MOTION_STRATEGY}}
  // Prefer purposeful feedback and transitions. Motion should reinforce hierarchy or state, not decorate every surface.

# Architecture and Navigation
- **Route map:** {{ROUTE_MAP}}
- **Navigation model:** {{NAVIGATION_MODEL}}
  // Keep main destinations and frequent actions compact. Use progressive disclosure for secondary settings, advanced filters, and infrequent actions; keep essential information and the primary workflow directly accessible.
- **Responsive transformation:** {{RESPONSIVE_TRANSFORMATION}}
  // Describe how the composition changes on mobile, tablet, and desktop rather than merely collapsing every grid to one column.
- **Primary flow:** {{PRIMARY_FLOW}}

# Page Decisions

For each route, specify:
- its purpose and primary action;
- its dominant content or data;
- its smallest useful layout and which structure it can share with related routes;
- its loading, empty, error, and success states;
- the reusable components it genuinely needs.

# Data and Content
- Create realistic structured data for repeated content, navigation, and interactive states.
- Repeated data does not automatically require a card grid. Prefer a clear list or table when it supports scanning and comparison. Use cards, badges, charts, and imagery only when they communicate something useful.
- Use meaningful labels, helper text, validation messages, and calls to action.

# Surface and Boundary Rules
1. Establish hierarchy with whitespace, typography, alignment, imagery, scale, or background shifts before adding a container.
2. Borders communicate a meaningful interaction, state, data boundary, or separation. They do not wrap every `div`.
3. Keep default borders thin and low contrast. Thick or high-contrast borders require a deliberate visual reason.
4. Avoid nested bordered surfaces and repeated `border + rounded + shadow` combinations.
5. Use a consistent, restrained treatment for repeated content. Do not introduce extra surfaces or varied silhouettes merely to make a page look distinctive.
6. Header actions may be borderless or share one control group. Box each action separately only when enclosure communicates state or affordance.
7. Use one dominant separation technique per region. Do not stack glass, gradients, patterns, borders, and shadows as a default treatment.

# Implementation Standards
- React 19 + Vite + TypeScript.
- Tailwind CSS v4 with semantic CSS variables; do not hardcode theme colors throughout components.
- Lucide React for interface icons, charts only when data needs them, and Framer Motion only where motion adds meaning.
- Mobile-first responsiveness with usable touch targets and no overflow at tablet widths.
- Real routes, synchronized `APP_ROUTES`, and the required `HashRouter` preview bridge.

# Pre-Build Design Review
Before the final build:
1. Compare the result with the user's explicit style or reference and the screen's primary task.
2. Remove filler sections, unnecessary statistics, decorative badges, redundant labels, and competing primary actions.
3. Remove unnecessary borders, nested boxes, stacked effects, and individually boxed header controls.
4. Confirm the remaining regions have a purpose and the important information is easy to find on mobile and desktop.
5. Confirm all requested functionality, necessary data, navigation, and useful interaction states remain intact.
```
