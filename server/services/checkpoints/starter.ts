import type { IProjectMetadata } from '../../models/ProjectMetadata.mongoose.js';

export const INITIAL_TEMPLATE_CHECKPOINT_TITLE = 'Default template (no app built)';

type PreviewMetadata = Pick<IProjectMetadata, 'hasSuccessfulBuild' | 'checkpoints' | 'lastCheckpointId' |
  'internalPreviewRevision' | 'draftCheckpointRevision' | 'publishedUrl'>;

export function hasBuiltProjectPreview(project?: PreviewMetadata | null): boolean {
  if (!project?.hasSuccessfulBuild) return false;

  // Earlier maintenance could publish the untouched starter and set the build
  // flag. Only discount an unpublished preview tied to that sole checkpoint.
  const [checkpoint] = project.checkpoints ?? [];
  const starterOnly = !project.publishedUrl && project.checkpoints?.length === 1 &&
    checkpoint?.id === project.lastCheckpointId && checkpoint?.title === INITIAL_TEMPLATE_CHECKPOINT_TITLE &&
    project.internalPreviewRevision && project.internalPreviewRevision === project.draftCheckpointRevision;
  return !starterOnly;
}
