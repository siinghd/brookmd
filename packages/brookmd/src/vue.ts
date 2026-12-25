import { defineComponent, getCurrentInstance, h, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import type { DefineComponent, PropType, Ref } from "vue";
import type { BrookClient } from "./client";
import {
  MOUNT_OPTION_KEYS,
  pickMountOptions,
  tailOpenBlockId,
  type DomComponents,
  type LinkClickInfo,
  type MountOptions,
} from "./dom";
import {
  createClientSource,
  createMounter,
  createOwnedClient,
  type ClientOrContentProps,
  type Mounter,
  type StringErrorHandler,
  type StringOptions,
} from "./mount-binding";
import type { Decorator, ParserConfig, RenderMetricsHook, UrlTransform } from "./types-core";

/**
 * Vue 3 bindings for {@link mountBrookMarkdown}. Thin lifecycle glue: mount the
 * framework-neutral DOM renderer on `onMounted`, tear it down on `onUnmounted`.
 *
 * The renderer owns all subscribe/diffing; this layer never re-implements it
 * and — per the renderer's contract — never calls `client.destroy()` (the
 * caller owns the worker/stream). Shipped as plain `.ts` (no SFC compiler in
 * the pipeline) via `defineComponent` + `h()`.
 */

/** Everything `mountBrookMarkdown` accepts, plus the client to subscribe to. */
export type UseBrookMarkdownOptions = { client: BrookClient } & MountOptions;

/**
 * Composable that mounts the renderer into a container ref. Returns
 * `{ container }` — bind it as the `ref` of the element you want filled.
 *
 * `getOpts` must read its fields lazily (e.g. `() => ({ client: props.client,
 * ... })`) so the watcher sees live prop identities. The renderer is remounted
 * when the client or any option changes identity, except `onLinkClick` and
 * `onRenderMetrics`, which are always called through the latest value.
 */
export function useBrookMarkdown(getOpts: () => UseBrookMarkdownOptions): {
  container: Ref<HTMLElement | null>;
} {
  const container = ref<HTMLElement | null>(null);
  let mounter: Mounter | null = null;

  function sync(): void {
    if (!container.value) return;
    mounter ??= createMounter(container.value);
    const opts = getOpts();
    mounter.update(opts.client, opts);
  }

  onMounted(sync);

  // The array is new on every run, so this fires whenever anything it read does.
  // That is fine: `update` is what decides whether to remount.
  watch(() => {
    const opts = getOpts();
    return [opts.client, ...MOUNT_OPTION_KEYS.map((key) => opts[key])];
  }, sync);

  // Vue auto-stops the watcher with the owning component. Only the mount is torn
  // down: the caller owns client.destroy(); we never call it.
  onUnmounted(() => mounter?.destroy());

  return { container };
}

/**
 * A fine-grained `Ref` to the streaming **tail** block id — the one block that
 * may still re-render — driven by Vue's reactivity. Subscribes to the client
 * once and writes a `shallowRef` only when the tail id changes, so a `computed`
 * or `watch` keyed off it re-evaluates *only* for the tail, never for the
 * committed body. Reading it renders nothing: {@link useBrookMarkdown} draws the
 * document; this mirrors {@link MountHandle.openBlockId} through Vue's primitive
 * for any extra tail-scoped work the caller schedules. Auto-unsubscribes on the
 * owning component's unmount.
 */
export function useTailBlockId(client: BrookClient): Ref<number | null> {
  const tail = shallowRef<number | null>(tailOpenBlockId(client.getSnapshot()));
  // A shallowRef assignment only triggers when the value actually changes, so
  // pure tail-html growth that keeps the same open id never re-fires watchers.
  const unsubscribe = client.subscribe(() => {
    tail.value = tailOpenBlockId(client.getSnapshot());
  });
  onUnmounted(unsubscribe);
  return tail;
}

/**
 * Mount options the component leaves alone, because Vue already puts them on its
 * wrapper `<div>` as attributes, where existing apps expect them. (Vue matches
 * `aria-live` to a declared `ariaLive` prop, so declaring them would move them.)
 */
type WrapperAttr = "id" | "role" | "ariaLive" | "ariaAtomic";
type VueMountOptions = Omit<MountOptions, WrapperAttr | "__fullRebuild">;

/**
 * Public props of the {@link BrookMarkdown} Vue component: a `client` you drive,
 * or a `content` string it diffs for you, plus the mount options.
 *
 * `class`, `id`, `role` and `aria-*` go to the wrapper `<div>`, as with any Vue
 * component. `className` goes to the renderer's own `.brook-md` root inside it.
 */
export interface BrookMarkdownVueProps extends VueMountOptions, ClientOrContentProps {}

// `default: undefined` throughout: Vue turns an absent Boolean prop into `false`,
// which would switch off the options that are on by default. `satisfies` keeps the
// list complete, since an undeclared option ends up as an attribute on the wrapper.
const MOUNT_PROPS = {
  components: { type: Object as PropType<DomComponents>, default: undefined },
  sanitize: { type: Function as PropType<(html: string) => string>, default: undefined },
  virtualize: { type: Boolean, default: undefined },
  stickToBottom: { type: Boolean, default: undefined },
  highlightCode: { type: Boolean, default: undefined },
  streamingHighlight: {
    type: [Boolean, String] as PropType<boolean | "wavefront" | "eager">,
    default: undefined,
  },
  batch: { type: Boolean, default: undefined },
  morphOpenBlocks: { type: Boolean, default: undefined },
  reveal: { type: Boolean, default: undefined },
  decorators: { type: Array as PropType<Decorator[]>, default: undefined },
  urlTransform: { type: Function as PropType<UrlTransform>, default: undefined },
  className: { type: String, default: undefined },
  // Declared as real props (not emit listeners): Vue resolves a declared `onX`
  // prop from `props` before it ever reaches `attrs`.
  onLinkClick: {
    type: Function as PropType<(event: MouseEvent, link: LinkClickInfo) => void>,
    default: undefined,
  },
  onRenderMetrics: { type: Function as PropType<RenderMetricsHook>, default: undefined },
} satisfies Record<keyof VueMountOptions, unknown>;

/**
 * Component wrapper around {@link useBrookMarkdown}. Renders a single `<div>`
 * whose ref is the mount container.
 *
 * ```vue
 * <BrookMarkdown :content="message.text" :streaming="!message.done" />
 * <BrookMarkdown :client="client" />
 * ```
 *
 * With `content` the component owns a client and destroys it on unmount. Pass
 * `:streaming="false"` once the text is final; it is never inferred.
 *
 * The return type is annotated with an explicit, single-type-argument
 * `DefineComponent<BrookMarkdownVueProps>` instead of letting `tsc` inline
 * `defineComponent`'s inferred type. The inferred form bakes the *build-time*
 * Vue version's `DefineComponent` arity into the emitted `.d.ts`, which breaks
 * consumers on an older Vue within the declared `vue >=3` peer range (TS2707).
 * A single explicit type arg is portable across all of Vue 3.x.
 */
export const BrookMarkdown: DefineComponent<BrookMarkdownVueProps> = defineComponent({
  name: "BrookMarkdown",
  props: {
    ...MOUNT_PROPS,
    client: { type: Object as PropType<BrookClient | null>, default: undefined },
    content: { type: String as PropType<string | null>, default: undefined },
    streaming: { type: Boolean, default: undefined },
    config: { type: Object as PropType<ParserConfig>, default: undefined },
    onError: { type: Function as PropType<StringErrorHandler>, default: undefined },
  },
  setup(props) {
    const instance = getCurrentInstance();
    // `props` cannot tell `:content="undefined"` (text that has not arrived) from
    // no `content` at all (a mistake); what the parent passed can.
    const source = createClientSource(
      () => props,
      () => "content" in (instance?.vnode.props ?? {}),
    );
    source.current(); // report a missing client/content from setup, not from a hook
    const { container } = useBrookMarkdown(() => ({ client: source.current(), ...pickMountOptions(props) }));
    // Feeding is what starts a worker, so it happens only in the browser.
    onMounted(source.feed);
    watch([() => props.client, () => props.content, () => props.streaming], source.feed);
    onUnmounted(source.destroy);
    return () => h("div", { ref: container });
  },
});

/**
 * Own a {@link BrookClient} driven by a CONTROLLED full string — the Vue analogue
 * of React's `useBrookMarkdownString`, for UIs that hold a streaming message as a
 * single growing string (a `ref`/computed) rather than as a stream. Pass a getter
 * for the whole document-so-far; on every change {@link BrookClient.setContent}
 * diffs it and does the minimal work (prefix-extension appends only the delta;
 * any divergence resets and reparses).
 *
 * Pass `streaming: false` (via `getOptions`) once the content is final to
 * finalize the stream and commit its last block. If `streaming` is omitted or
 * `true` the stream is left OPEN — inferring "done" from an absent flag is
 * deliberately avoided (it would re-finalize on every token for callers that
 * grow the string without the flag — an O(n²) reparse trap). `config` is read
 * once at construction and is immutable thereafter, so it is not a change
 * trigger. `onError` hears about parse errors and worker failures.
 *
 * **Returns the owned client** — a deliberate divergence from {@link useBrookMarkdown}
 * (which returns `{ container }`). Mirroring React's hook, this composes with the
 * component as `<BrookMarkdown :client="client" />` (and lets you read
 * `outline()` / `getMetrics()` off it). The client is created in the composable
 * body (constructor is worker-free → SSR-safe) and destroyed on unmount.
 *
 * SSR-safety: `setContent` is what spawns a Worker (via `append`), so it is
 * called ONLY in `onMounted` and a NON-immediate `watch` — never during the
 * server render path (`setup` constructs the client but neither lifecycle hook
 * nor the non-immediate watch fires on the server).
 */
export function useBrookMarkdownString(
  getContent: () => string,
  getOptions?: () => StringOptions,
): BrookClient {
  // One client per composable instance. Constructor is worker-free, so this is
  // safe to run in setup() during SSR; config is read once and is immutable.
  const client = createOwnedClient(getOptions?.()?.config, () => getOptions?.()?.onError);

  // Reconcile the parser to the controlled string. setContent diffs internally,
  // so this is correct whether `content` grows by a token or is swapped wholesale.
  // `streaming === false` (never `!streaming`) → only an explicit false finalizes;
  // an absent/true flag leaves the stream open.
  const apply = (): void => {
    client.setContent(getContent(), { done: getOptions?.()?.streaming === false });
  };

  // Initial feed + every change. NOT { immediate: true }: an immediate watch runs
  // in setup() — i.e. during SSR — and would spawn a Worker on the server. The
  // initial feed is onMounted (client-only); the watch covers later changes.
  onMounted(apply);
  watch([getContent, () => getOptions?.()?.streaming], apply);

  // This composable OWNS the client (unlike useBrookMarkdown, which takes one), so
  // it destroys it here. Vue auto-stops the watcher on unmount.
  onUnmounted(() => client.destroy());

  return client;
}
