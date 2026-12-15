# Image Creation Workspace

## Purpose

The image workspace takes a user's idea or reference image through generation, review, editing, comparison, and export. Its page structure follows the supplied dashboard reference while keeping the image workflow and existing project boundaries intact. Use “云章” wherever a product brand name is needed.

## Main path

1. Select or create a project.
2. Start with a text description, add a local image, choose an existing work or material, or fill a prompt from the prompt library.
3. Review the image mode, primary edit target, supporting references, and generation settings in the persistent composer.
4. Submit and follow progress in the task queue. Recover from failures by retrying or resuming tracking where supported.
5. Review newest results first, compare up to four, continue editing, reuse a prompt, or export a selected image.

## Page regions

- **Project bar:** project selection and rename, save state, service label, task/version history, workflow assistant, and export.
- **Welcome overview:** image-creation message and a focus action for the composer.
- **Quick start:** four shortcuts tied to current features: image generation, image editing, free canvas, and video.
- **Task center:** current progress, job states, errors, cancellation, retry, and resume-tracking actions.
- **Studio:** newest-first recent works, single-image preview, comparison, or first-use prompt examples.
- **Right rail:** workflow assistant entry and live workspace status for the image service, saving, active jobs, and completed works.
- **Composer dock:** project-persisted prompt, references, image parameters, keyboard submission, and project-switch lock state.
- **Project records dialog:** task activity and version history share one dialog with two accessible tabs.

## Visual direction

Follow the supplied deep navy and blue-violet visual direction with a palette scoped to this workspace page. Do not change shared theme tokens, application chrome, or global navigation. Keep generated images visually dominant and avoid adding frames around the image itself. Do not extract artwork from the reference screenshot; branding assets remain owned by the application shell and settings module. Workspace icons use the existing lucide-react components. Quick-start cards only expose capabilities already present in the application.

The video entry opens the existing local video workbench, which builds video from still images and transitions; do not describe it as AI video generation.

## States and behavior

- **Loading / project recovery:** explain the current issue and provide the existing retry action.
- **First use:** show two optional prompts that fill the composer; neither auto-submits.
- **Submitting / running:** show task progress in the page and lock only controls that cannot safely change during submission or project switching.
- **Partial or failed result:** keep completed images visible, explain failed jobs, and expose supported recovery actions.
- **Editing:** identify the first reference as the modification target, label additional images as supporting references, and expose “退出修改”.
- **Comparison:** allow two to four selected images; default to the newest two when entering comparison if none are selected.
- **Project switch:** avoid displaying another project's results during asynchronous attachment and preserve project-local drafts.
- **Export:** export the selected result; show local-file limitations in browser preview.

## Accessibility and responsive behavior

- Use semantic section headings, labelled groups, native buttons, `aria-pressed` for view and history tabs, and live status text for submission.
- Keep keyboard focus visible and support `Ctrl/⌘ + Enter` for submission; `Escape` cancels project renaming.
- Respect reduced-motion and the application's animation-off preference.
- On narrow screens, stack overview and work regions, keep quick starts in a two-column grid, make reference thumbnails and view controls horizontally reachable, and retain the composer at the bottom.

## Boundaries

Do not change `App.tsx`, the shell, global navigation, shared theme tokens, service command contracts, other product modules, or external model/publishing behavior as part of this page design.
