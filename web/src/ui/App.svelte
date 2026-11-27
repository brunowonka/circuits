<script lang="ts">
import { onMount } from 'svelte';
import PartsPalette from './components/PartsPalette.svelte';
import PropertyInspector from './components/PropertyInspector.svelte';
import SchematicViewport from './components/SchematicViewport.svelte';
import StatusStrip from './components/StatusStrip.svelte';
import TopBar from './components/TopBar.svelte';
import MemoryDetailModal from './modals/MemoryDetailModal.svelte';
import PackageIcModal from './modals/PackageIcModal.svelte';
import ProjectManagerModal from './modals/ProjectManagerModal.svelte';
import QuotaExceededModal from './modals/QuotaExceededModal.svelte';
import { createWorkspaceStore } from './state/workspace.svelte';
import type { ShortcutKeyEvent } from './state/workspaceLogic';

const workspace = createWorkspaceStore();

onMount(() => {
  void workspace.init();
  return () => {
    workspace.dispose();
  };
});

function toShortcutEvent(event: KeyboardEvent): ShortcutKeyEvent {
  const target = event.target;
  return {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    repeat: event.repeat,
    targetTagName: target instanceof Element ? target.tagName : null,
    targetIsContentEditable: target instanceof HTMLElement ? target.isContentEditable : false,
  };
}

function handleGlobalKeyDown(event: KeyboardEvent): void {
  const res = workspace.handleKeyDown(toShortcutEvent(event));
  if (res.preventDefault) {
    event.preventDefault();
  }
}

function handleGlobalKeyUp(event: KeyboardEvent): void {
  const res = workspace.handleKeyUp(toShortcutEvent(event));
  if (res.preventDefault) {
    event.preventDefault();
  }
}

function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (workspace.isDirty) {
    event.preventDefault();
  }
}
</script>

<svelte:window
  onkeydown={handleGlobalKeyDown}
  onkeyup={handleGlobalKeyUp}
  onblur={() => workspace.handleWindowBlur()}
  onbeforeunload={handleBeforeUnload}
/>

<div class="app-shell">
  <TopBar {workspace} />

  <div class="workspace-main">
    <PartsPalette {workspace} />
    <SchematicViewport {workspace} />
    <PropertyInspector {workspace} />
  </div>

  <StatusStrip {workspace} />

  {#if workspace.activeModal === 'project-manager'}
    <ProjectManagerModal {workspace} />
  {:else if workspace.activeModal === 'package-ic'}
    <PackageIcModal {workspace} />
  {:else if workspace.activeModal === 'quota-exceeded'}
    <QuotaExceededModal {workspace} />
  {:else if workspace.activeModal === 'memory-detail'}
    <MemoryDetailModal {workspace} />
  {/if}
</div>

<style>
  .app-shell {
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--bg-canvas);
    color: var(--text-primary);
  }

  .workspace-main {
    flex: 1;
    min-height: 0;
    width: 100%;
    display: flex;
    overflow: hidden;
  }
</style>
