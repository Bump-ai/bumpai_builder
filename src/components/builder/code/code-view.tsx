"use client";

import * as React from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BuilderVirtualFile, FileNode, ProjectFile } from "@/types";
import { FileTree } from "./file-tree";
import { CodeViewer } from "./code-viewer";
import { getFileTree, readFile, saveProjectFile } from "@/lib/api/builder";

const EMPTY_FILES: BuilderVirtualFile[] = [];
const EMPTY_TREE: FileNode[] = [];
const EMPTY_VERSIONS: Record<string, number> = {};

function treeFromVirtualFiles(files: BuilderVirtualFile[]): FileNode[] {
  const root: FileNode[] = [];
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    let level = root;
    segments.forEach((segment, index) => {
      const isFile = index === segments.length - 1;
      let node = level.find((candidate) => candidate.name === segment);
      if (!node) {
        node = {
          name: segment,
          path: segments.slice(0, index + 1).join("/"),
          type: isFile ? "file" : "folder",
          ...(isFile ? {} : { children: [] }),
        };
        level.push(node);
      }
      if (!isFile) level = node.children || (node.children = []);
    });
  }
  return root;
}

function firstFile(nodes: FileNode[]): FileNode | null {
  for (const node of nodes) {
    if (node.type === "file") return node;
    const child = firstFile(node.children || []);
    if (child) return child;
  }
  return null;
}

/** Code view (docs: Dashboard) — file tree + code viewer. */
interface CodeViewProps {
  active?: boolean;
  canEdit?: boolean;
  agentBusy?: boolean;
  runtimeRevision?: string;
  onEnsureRuntime?: () => boolean | void;
  runtimeFailed?: boolean;
  projectId: string;
  files?: BuilderVirtualFile[];
  sourceFiles?: BuilderVirtualFile[];
  sourceTruncated?: boolean;
  sourceOmittedFileCount?: number;
  fileTree?: FileNode[];
  fileTreeVersion?: number;
  fileContentVersions?: Record<string, number>;
  runtimeReady?: boolean;
  savedVersion?: number;
}

export function CodeView({
  active = true,
  canEdit = false,
  agentBusy = false,
  runtimeRevision,
  onEnsureRuntime,
  runtimeFailed = false,
  projectId,
  files = EMPTY_FILES,
  sourceFiles = EMPTY_FILES,
  sourceTruncated = false,
  sourceOmittedFileCount = 0,
  fileTree: runtimeFileTree = EMPTY_TREE,
  fileContentVersions = EMPTY_VERSIONS,
  runtimeReady = false,
  savedVersion = 0,
}: CodeViewProps) {
  const [fileTree, setFileTree] = React.useState<FileNode[]>([]);
  const [selectedFile, setSelectedFile] = React.useState<ProjectFile | null>(null);
  const [loadingFile, setLoadingFile] = React.useState(false);
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState(0);
  const [drafts, setDrafts] = React.useState<Record<string, { base: string; text: string }>>({});
  const [draftOwner, setDraftOwner] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [saveMessage, setSaveMessage] = React.useState<string | null>(null);
  const [workspaceRequested, setWorkspaceRequested] = React.useState(false);
  const [workspaceAttempt, setWorkspaceAttempt] = React.useState(0);
  const [workspaceError, setWorkspaceError] = React.useState<string | null>(null);
  const cache = React.useRef(new Map<string, { revision: string; file: ProjectFile }>());
  const draftRef = React.useRef(drafts);
  draftRef.current = drafts;
  const virtualFiles = React.useMemo(() => files.length ? files : sourceFiles, [files, sourceFiles]);

  React.useEffect(() => {
    if (!active) return;
    if (runtimeFileTree.length) {
      setFileTree(runtimeFileTree);
      return;
    }
    if (virtualFiles.length) {
      setFileTree(treeFromVirtualFiles(virtualFiles));
      return;
    }
    void getFileTree(projectId).then(setFileTree);
  }, [active, projectId, runtimeFileTree, virtualFiles]);

  React.useEffect(() => {
    cache.current.clear();
    setSelectedPath(null);
    setSelectedFile(null);
    setDrafts({});
    setWorkspaceRequested(false);
    setWorkspaceError(null);
  }, [projectId]);

  React.useEffect(() => {
    if (runtimeReady) {
      setWorkspaceRequested(false);
      setWorkspaceError(null);
      return;
    }
    if (!workspaceRequested) return;
    if (runtimeFailed) {
      setWorkspaceError('Your workspace could not connect. Your edits are kept here.');
      return;
    }
    const timer = window.setTimeout(() => setWorkspaceError('Your workspace is taking longer to connect. Your edits are kept here.'), 180_000);
    return () => window.clearTimeout(timer);
  }, [runtimeReady, runtimeFailed, workspaceRequested, workspaceAttempt]);

  const ensureWorkspace = () => {
    if (runtimeReady) return;
    setWorkspaceRequested(true);
    setWorkspaceAttempt(value => value + 1);
    setWorkspaceError(null);
    try {
      if (!onEnsureRuntime || onEnsureRuntime() === false) setWorkspaceError('Reconnect to your project to save. Your edits are kept here.');
    } catch { setWorkspaceError('Your workspace could not connect. Your edits are kept here.'); }
  };

  React.useEffect(() => {
    const key = `bumpai:code-drafts:${projectId}`;
    try {
      const saved: unknown = JSON.parse(window.sessionStorage.getItem(key) || '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        setDrafts(Object.fromEntries(Object.entries(saved).filter(([, value]) => value && typeof value === 'object' &&
          typeof value.base === 'string' && typeof value.text === 'string' && value.base.length <= 1024 * 1024 && value.text.length <= 1024 * 1024)));
      }
    } catch { /* The in-memory draft remains available if session storage is unavailable. */ }
    setDraftOwner(projectId);
    return () => {
      try { window.sessionStorage.setItem(key, JSON.stringify(draftRef.current)); } catch { /* Preserve memory until the view closes. */ }
    };
  }, [projectId]);

  React.useEffect(() => {
    if (draftOwner !== projectId) return;
    const timer = window.setTimeout(() => {
      try { window.sessionStorage.setItem(`bumpai:code-drafts:${projectId}`, JSON.stringify(drafts)); }
      catch { setSaveMessage('Your draft remains open. Save before leaving to preserve it.'); }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [projectId, draftOwner, drafts]);

  React.useEffect(() => {
    if (!selectedPath) setSelectedPath(firstFile(fileTree)?.path ?? null);
  }, [fileTree, selectedPath]);

  const virtual = virtualFiles.find(file => file.path === selectedPath);
  const fileVersion = selectedPath ? fileContentVersions[selectedPath] ?? 0 : 0;
  React.useEffect(() => {
    if (!active || !selectedPath) return;
    let cancelled = false;
    // Tree-only events never invalidate unrelated file contents. The endpoint
    // chooses a ready runner or saved checkpoint without waking a runner.
    const revision = `${projectId}:${runtimeReady}:${fileVersion}:${runtimeReady ? runtimeRevision ?? "" : savedVersion}:${virtual?.updatedAt ?? ""}`;
    const cached = cache.current.get(selectedPath);
    setError(null);
    if (cached?.revision === revision) {
      setSelectedFile(cached.file);
      setLoadingFile(false);
      return;
    }
    setLoadingFile(true);
    void readFile(projectId, selectedPath).then(file => {
      if (cancelled) return;
      // Snapshots can seed offline/mock views, but cannot replace a current
      // runner read or resurrect an edited/deleted path with stale contents.
      const result = file ? { ...file, language: file.language ?? virtual?.language ?? selectedPath.split(".").pop() } : (!runtimeReady && !fileVersion && virtual
        ? { path: virtual.path, name: virtual.path.split("/").pop() || virtual.path, content: virtual.content, language: virtual.language }
        : null);
      setSelectedFile(result);
      if (result) cache.current.set(selectedPath, { revision, file: result });
      else setError("This file is not available yet. Select it again to retry.");
    }).catch(() => {
      if (!cancelled) { setSelectedFile(null); setError("Couldn't load this file. Select it again to retry."); }
    }).finally(() => { if (!cancelled) setLoadingFile(false); });
    return () => { cancelled = true; };
  }, [active, projectId, selectedPath, runtimeReady, runtimeRevision, fileVersion, savedVersion, retry, virtual]);

  React.useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (Object.values(drafts).some(draft => draft.base !== draft.text)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafts]);

  const draft = selectedPath ? drafts[selectedPath] : undefined;
  const displayedFile = selectedFile?.path === selectedPath ? selectedFile : draft && selectedPath
    ? { path: selectedPath, name: selectedPath.split('/').pop() || selectedPath, content: draft.base }
    : null;
  const save = async () => {
    if (!selectedPath || !draft || saving || !canEdit || agentBusy || !runtimeReady) return;
    const path = selectedPath;
    setSaving(true);
    setSaveMessage(null);
    try {
      const saved = await saveProjectFile(projectId, path, draft.text, draft.base);
      setDrafts(current => { const next = { ...current }; delete next[path]; return next; });
      cache.current.delete(path);
      setRetry(value => value + 1);
      setSaveMessage(saved.durable ? 'Saved to the live preview and checkpoint.' : 'Saved in the live preview. Cloud backup will retry.');
    } catch (error) {
      setSaveMessage(error instanceof Error ? error.message : 'Could not save. Your editor draft is retained.');
    } finally { setSaving(false); }
  };

  const onSelect = (node: FileNode) => {
    if (node.type === "file") {
      setSaveMessage(null);
      if (node.path === selectedPath && error) setRetry(value => value + 1);
      setSelectedPath(node.path);
    }
  };

  return (
    <div className="flex size-full flex-col">
      {workspaceRequested && !runtimeReady ? <div role="status" className="flex items-center gap-3 border-b border-line bg-surface-2 px-4 py-3 text-xs text-fg-muted">
        {!workspaceError && <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />}
        <span className="flex-1">{workspaceError || 'Preparing your workspace… You can edit now. Saving will be available when it’s ready.'}</span>
        {workspaceError && <Button type="button" size="sm" variant="secondary" onClick={ensureWorkspace}><RotateCcw aria-hidden />Retry connection</Button>}
      </div> : null}
      {sourceTruncated && !runtimeFileTree.length && !files.length ? (
        <div className="border-b border-border bg-surface-2 px-3 py-1.5 text-xs text-muted-foreground">
          Some generated, dependency, binary, or oversized files are hidden from the browser source view ({sourceOmittedFileCount} file{sourceOmittedFileCount === 1 ? "" : "s"} omitted).
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <FileTree
          projectId={projectId}
          fileTree={fileTree}
          selectedPath={selectedPath}
          onSelect={onSelect}
        />
        <div className="min-w-0 flex-1 bg-surface-1">
          {error && <p role="status" className="px-4 py-2 text-sm text-fg-muted">{error}</p>}
          {saveMessage ? <p role="status" className="px-4 py-2 text-xs text-fg-muted">{saveMessage}</p> : null}
          <CodeViewer file={displayedFile} loading={loadingFile && !draft} value={draft?.text}
            canEdit={canEdit} saving={saving} saveDisabled={agentBusy || !runtimeReady} workspaceStarting={!runtimeReady}
            conflict={Boolean(draft && selectedFile?.path === selectedPath && draft.base !== selectedFile.content)}
            onEdit={() => { if (selectedFile) { setDrafts(current => ({ ...current, [selectedFile.path]: { base: selectedFile.content, text: selectedFile.content } })); setSaveMessage(null); if (!workspaceRequested || workspaceError) ensureWorkspace(); } }}
            onChange={text => { if (selectedPath) { setDrafts(current => current[selectedPath] ? { ...current, [selectedPath]: { ...current[selectedPath], text } } : current); if (!runtimeReady && !workspaceRequested) ensureWorkspace(); } }}
            onSave={() => void save()}
            onDiscard={() => { if (selectedPath) { setDrafts(current => { const next = { ...current }; delete next[selectedPath]; return next; }); setRetry(value => value + 1); setSaveMessage(null); } }} />
        </div>
      </div>
    </div>
  );
}
