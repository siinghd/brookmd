import { BrookClient } from "./client";
import { MOUNT_OPTION_KEYS, mountBrookMarkdown, pickMountOptions, type MountHandle, type MountOptions } from "./dom";
import type { ParserConfig } from "./types-core";
import { warnOnce } from "./warn";

// What the Vue, Solid and Svelte bindings share: they differ only in how each
// framework says "a prop may have changed" and "this is going away".

/** Handlers are called through the latest props, so a new function identity on
 *  every render (an inline arrow) does not remount. Only adding or removing one
 *  does, because the renderer decides at mount whether to listen at all. */
const HANDLERS = { onLinkClick: true, onRenderMetrics: true } as const;
const isHandler = (key: keyof MountOptions): key is keyof typeof HANDLERS => key in HANDLERS;

export interface Mounter extends MountHandle {
  /** Bring the mount in line with the current props. Remounts only if the client
   *  or an option changed; cheap enough to call on every update. */
  update(client: BrookClient, options: MountOptions): void;
}

export function createMounter(container: HTMLElement): Mounter {
  let handle: MountHandle | null = null;
  let client: BrookClient | null = null;
  let current: MountOptions = {};

  function destroy(): void {
    handle?.destroy();
    handle = null;
    client = null;
  }

  return {
    update(nextClient, options) {
      const next = pickMountOptions(options);
      const changed = MOUNT_OPTION_KEYS.filter((key) =>
        isHandler(key) ? !next[key] !== !current[key] : next[key] !== current[key],
      );
      if (handle !== null && nextClient === client && changed.length === 0) {
        current = next; // the handlers may be new
        return;
      }
      if (handle !== null && nextClient === client) warnUnstable(changed, current, next);
      destroy();
      client = nextClient;
      current = next;
      handle = mountBrookMarkdown(nextClient, container, {
        ...next,
        onLinkClick: next.onLinkClick && ((event, link) => current.onLinkClick?.(event, link)),
        onRenderMetrics: next.onRenderMetrics && ((id, metrics) => current.onRenderMetrics?.(id, metrics)),
      });
    },
    destroy,
    refresh: () => handle?.refresh(),
    openBlockId: () => handle?.openBlockId() ?? null,
  };
}

// An object or function written inline in a template is a new one per render, and
// each one rebuilds the whole document. That looks like slowness, not like a bug.
function warnUnstable(changed: (keyof MountOptions)[], prev: MountOptions, next: MountOptions): void {
  try {
    if (process.env.NODE_ENV !== "production") {
      for (const key of changed) {
        const [a, b] = [prev[key], next[key]];
        if (!a || !b || typeof a !== typeof b || (typeof b !== "object" && typeof b !== "function")) continue;
        warnOnce(
          `unstable-mount-option-${key}`,
          `brookmd: the \`${key}\` option changed identity, so the whole document was rendered again. ` +
            `If you write it inline, move it out of the template (or memoize it) so that it stays the ` +
            `same object between updates.`,
        );
      }
    }
  } catch {} // no `process`: see warn.ts
}

/** Where a string-driven binding reports errors, as on the React components. */
export type StringErrorHandler = (err: Error & { fatal?: boolean }) => void;

export interface StringOptions {
  /** Parser flags. Read once, when the client is created. */
  config?: ParserConfig;
  /** `false` finalizes, which closes the last block. Never inferred. */
  streaming?: boolean;
  /** A parse error, or a worker failure (`err.fatal` set). Default: `console.error`. */
  onError?: StringErrorHandler;
}

/** A client the binding owns. `getOnError` is read when an error happens, so an
 *  inline handler is always the current one. */
export function createOwnedClient(
  config: ParserConfig | undefined,
  getOnError: () => StringErrorHandler | undefined,
): BrookClient {
  return new BrookClient({
    config,
    onError: ({ message, fatal }) => {
      const onError = getOnError();
      if (onError) onError(Object.assign(new Error(message), { fatal }));
      // eslint-disable-next-line no-console
      else console.error("brookmd worker error:", message);
    },
  });
}

/** Props of the components that take either a client or a string. */
export interface ClientOrContentProps extends StringOptions {
  client?: BrookClient | null;
  content?: string | null;
}

export interface ClientSource {
  /** The client to render. Creates the owned one the first time it is needed. */
  current(): BrookClient;
  /** Feed the current `content` to the owned client; a no-op for a caller's. */
  feed(): void;
  destroy(): void;
}

/**
 * Resolve `client` or `content` to one client, following the React component:
 * `client` wins, a named but null `content` is an empty document, and when a prop
 * is cleared the last client stays. Only naming neither is an error.
 *
 * Nothing here starts a worker until `feed`, so `current` is safe on a server.
 */
export function createClientSource(getProps: () => ClientOrContentProps, namesContent: () => boolean): ClientSource {
  let own: BrookClient | null = null;
  let last: BrookClient | null = null;

  function current(): BrookClient {
    const props = getProps();
    if (props.client) {
      own?.destroy();
      own = null;
      return (last = props.client);
    }
    if (props.content == null && last !== null) return last;
    if (props.content == null && !namesContent()) {
      throw new Error(
        "<BrookMarkdown>: nothing to render. Pass `content` (a markdown string) or `client` " +
          "(a BrookClient you drive yourself).",
      );
    }
    own ??= createOwnedClient(props.config, () => getProps().onError);
    return (last = own);
  }

  return {
    current,
    feed() {
      const { content, streaming } = getProps();
      const client = current();
      if (client === own) client.setContent(content ?? "", { done: streaming === false });
    },
    destroy() {
      own?.destroy();
      own = null;
    },
  };
}
