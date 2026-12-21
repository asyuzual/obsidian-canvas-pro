import {attempt, type Cleanup} from './lifecycle';

interface Observer {
  before?(input: unknown, replace: boolean): void;
  after(input: unknown, replace: boolean, completed: boolean): void;
}

interface Hook {
  target: object;
  key: string;
  observers: Observer[];
  restore(this: void): boolean;
}

// Look up the installed function, so a new external wrapper is never mistaken
// for ours. Never modify a prototype shared between different canvases.
const hooks = new WeakMap<object, Hook>();

export function canObserve(target: object, key: string) {
  const own = Object.getOwnPropertyDescriptor(target, key);
  return own ? !!own.configurable : Object.isExtensible(target);
}

function install(target: object, key: string) {
  if (!canObserve(target, key)) return;
  const previous: unknown = Reflect.get(target, key);
  if (typeof previous !== 'function') return;
  const existing = hooks.get(previous);
  if (existing?.target === target && existing.key === key) return existing;

  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  const hook: Hook = {
    target,
    key,
    observers: [],
    restore() {
      if (hook.observers.length) return true;
      if (Object.getOwnPropertyDescriptor(target, key)?.value !== wrapped)
        return false;
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
      return true;
    },
  };
  const wrapped = function (this: unknown, ...args: unknown[]) {
    // A subscription change during a native call takes effect immediately
    // on removal. A new observer starts at the next call.
    const active = hook.observers;
    const replace = args[1] !== false;
    for (const observer of active)
      if (observer.before)
        attempt('before ' + key, () => observer.before?.(args[0], replace));
    let completed = false;
    try {
      const result = Reflect.apply(previous, this, args) as unknown;
      completed = true;
      return result;
    } finally {
      for (const observer of active) {
        if (active !== hook.observers && !hook.observers.includes(observer))
          continue;
        attempt('after ' + key, () =>
          observer.after(args[0], replace, completed),
        );
      }
    }
  };
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value: wrapped,
  });
  hooks.set(wrapped, hook);
  return hook;
}

/** Share one native call without sharing feature state or failure handling. */
export function observeMethod(
  target: object,
  key: string,
  cleanup: Cleanup,
  observer: Observer,
) {
  const hook = install(target, key);
  if (!hook) return false;
  hook.observers = [...hook.observers, observer];
  cleanup.add(() => {
    hook.observers = hook.observers.filter(item => item !== observer);
    // A later history wrapper may unwind in the same unload cycle.
    if (!hook.restore())
      queueMicrotask(() => attempt('restore ' + key, hook.restore));
  });
  return true;
}
