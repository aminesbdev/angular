/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import type {ApplicationRef} from '../application/application_ref';
import {EnvironmentProviders, makeEnvironmentProviders, provideEnvironmentInitializer} from '../di';
import {setWebMcpBootstrapImpl} from '../platform/bootstrap';
import {getPlatform} from '../platform/platform';
import {noop} from '../util/noop';
import {declareExperimentalWebMcpTool, getModelContext} from './declare_tool';
import type {ToolDescriptor} from './types';

/**
 * Provides a list of WebMCP tools tied to the lifecycle of the associated `Injector`.
 *
 * The tools are automatically registered when the environment is initialized
 * and unregistered when the associated injector is destroyed.
 *
 * When called before the application bootstraps, this also asks AI agents to wait
 * (with `document.modelContext.waitForToolsUntil()`) until the tools are registered,
 * or until the application is stable if the tools are never registered, for example
 * because they are provided on a route which isn't rendered.
 *
 * The `tools[number].execute` function is invoked in the injection context of the
 * associated `Injector`.
 *
 * @param tools The tools to register and execute when invoked by an AI agent.
 * @returns An {@link EnvironmentProviders} that can be used in `bootstrapApplication`
 *     or route providers.
 * @experimental
 */
export function provideExperimentalWebMcpTools<const InputSchema extends object>(
  tools: ToolDescriptor<InputSchema>[],
): EnvironmentProviders {
  const release = waitForToolsUntilDeclared();
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => {
      for (const tool of tools) declareExperimentalWebMcpTool(tool);
      release();
    }),
  ]);
}

/** Functions releasing the holds which haven't been released yet. */
const pendingReleases = new Set<() => void>();

/**
 * Asks AI agents to wait until the tools provided by the caller are declared.
 *
 * Tools provided before the application bootstraps are only registered once their
 * environment injector is created, which happens after the app initializers for route
 * providers, and never if the route isn't rendered. So the hold is released either when
 * the tools are declared, or when the application becomes stable after bootstrap.
 *
 * @returns A function releasing the hold.
 */
function waitForToolsUntilDeclared(): () => void {
  // Once the platform exists, the application already started bootstrapping, so there's
  // no bootstrap left to release the hold.
  if ((typeof ngServerMode !== 'undefined' && ngServerMode) || getPlatform()) return noop;

  const modelContext = getModelContext();
  // Not every browser supporting WebMCP implements `waitForToolsUntil`.
  if (typeof modelContext?.waitForToolsUntil !== 'function') return noop;

  let resolve!: () => void;
  const toolsDeclared = new Promise<void>((r) => (resolve = r));
  try {
    modelContext.waitForToolsUntil(toolsDeclared);
  } catch {
    // Throws when the document isn't allowed to use the "tools" feature, in which case
    // there are no agents to tell.
    return noop;
  }

  const release = () => {
    pendingReleases.delete(release);
    resolve();
  };
  pendingReleases.add(release);
  setWebMcpBootstrapImpl(releaseWhenStable);
  return release;
}

/**
 * Releases the pending holds once the application is stable.
 *
 * The router keeps the application unstable while it navigates, and creates the injectors
 * of the routes it renders during that navigation. So any hold still pending at that point
 * is for tools which won't be registered, and agents shouldn't wait for them.
 */
function releaseWhenStable(appRef: ApplicationRef): void {
  const releaseAll = () => {
    for (const release of pendingReleases) release();
  };
  appRef.whenStable().then(releaseAll);
  appRef.onDestroy(releaseAll);
}
