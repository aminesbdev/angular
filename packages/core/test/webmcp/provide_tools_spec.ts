/**
 * @license
 * Copyright Google LLC All Rights Reserved.
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.dev/license
 */

import {bootstrapApplication} from '@angular/platform-browser';
import {provideRouter, Router, RouterOutlet, withAutoCleanupInjectors} from '@angular/router';
import {
  Component,
  createEnvironmentInjector,
  destroyPlatform,
  EnvironmentInjector,
  provideAppInitializer,
} from '../../src/core';
import {provideExperimentalWebMcpTools} from '../../src/webmcp/provide_tools';
import {Execute, ToolDescriptor} from '../../src/webmcp/types';
import {TestBed} from '../../testing';
import {
  installWebMcpMock,
  ModelContextMock,
  timeout,
  uninstallWebMcpMock,
  withBody,
} from '@angular/private/testing';

describe('provideExperimentalWebMcpTools', () => {
  let modelContext: ModelContextMock;

  beforeEach(() => {
    // Firefox throws a security error with this.
    Object.defineProperty(globalThis, 'originAgentCluster', {
      value: true,
      configurable: true,
    });
    modelContext = installWebMcpMock();
  });

  afterEach(() => {
    uninstallWebMcpMock();
  });

  it('should register tools when initialized', async () => {
    const execute = jasmine.createSpy<Execute>('execute').and.returnValue({
      content: [{type: 'text', text: 'Hello!'}],
    });

    const envInjector = createEnvironmentInjector(
      [
        provideExperimentalWebMcpTools([
          {
            name: 'testTool',
            description: 'A test tool',
            inputSchema: {type: 'object', properties: {}},
            execute,
          },
        ]),
      ],
      TestBed.inject(EnvironmentInjector),
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);

    const tools = await modelContext.getTools();
    const testTool = tools.find((t) => t.name === 'testTool')!;
    await modelContext.executeTool(testTool);
    expect(execute).toHaveBeenCalledOnceWith({}, jasmine.any(Object));

    envInjector.destroy();
  });

  it('should unregister tools when the injector is destroyed', async () => {
    const envInjector = createEnvironmentInjector(
      [
        provideExperimentalWebMcpTools([
          {
            name: 'testTool',
            description: 'A test tool',
            inputSchema: {type: 'object', properties: {}},
            execute: async () => ({content: []}),
          },
        ]),
      ],
      TestBed.inject(EnvironmentInjector),
    );

    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'testTool'})]);

    envInjector.destroy();

    expect(await modelContext.getTools()).toEqual([]);
  });

  it('should work with route providers', async () => {
    @Component({
      selector: 'test-comp',
      template: '',
    })
    class TestComp {}

    TestBed.configureTestingModule({
      imports: [TestComp],
      providers: [
        provideRouter(
          [
            {
              path: 'test',
              component: TestComp,
              providers: [
                provideExperimentalWebMcpTools([
                  {
                    name: 'routeTool',
                    description: 'A route tool',
                    inputSchema: {type: 'object', properties: {}},
                    execute: async () => ({content: []}),
                  },
                ]),
              ],
            },
          ],
          withAutoCleanupInjectors(),
        ),
      ],
    });

    const router = TestBed.inject(Router);
    const rootFixture = TestBed.createComponent(TestComp);
    await rootFixture.whenStable();

    // No tools should be registered initially
    expect(await modelContext.getTools()).toEqual([]);

    // Navigate to the route to register the tools
    await router.navigateByUrl('/test');
    expect(await modelContext.getTools()).toEqual([jasmine.objectContaining({name: 'routeTool'})]);

    // Navigate away to destroy route environment injector context
    await router.navigateByUrl('/');
    expect(await modelContext.getTools()).toEqual([]);
  });

  describe('before the application bootstraps', () => {
    @Component({selector: 'test-app', imports: [RouterOutlet], template: '<router-outlet />'})
    class App {}

    @Component({template: ''})
    class Page {}

    const testTool: ToolDescriptor = {
      name: 'testTool',
      description: 'A test tool',
      inputSchema: {type: 'object', properties: {}},
      execute: async () => ({content: []}),
    };

    beforeEach(destroyPlatform);
    afterEach(destroyPlatform);

    it(
      'should make agents wait until the application registers the tools',
      withBody('<test-app></test-app>', async () => {
        const providers = provideExperimentalWebMcpTools([testTool]);
        expect(modelContext.toolsReady).toBeFalse();

        let finishInit!: () => void;
        const appRefPromise = bootstrapApplication(App, {
          providers: [
            provideAppInitializer(() => new Promise<void>((resolve) => (finishInit = resolve))),
            providers,
          ],
        });
        await timeout(0);

        // Released as soon as the tools are registered, while the app initializer is still pending.
        expect(await modelContext.getTools()).toEqual([
          jasmine.objectContaining({name: 'testTool'}),
        ]);
        expect(modelContext.toolsReady).toBeTrue();

        finishInit();
        (await appRefPromise).destroy();
      }),
    );

    it(
      'should make agents wait for the tools of the initial route until it is rendered',
      withBody('<test-app></test-app>', async () => {
        const providers = provideExperimentalWebMcpTools([testTool]);

        let finishInit!: () => void;
        const appRefPromise = bootstrapApplication(App, {
          providers: [
            provideAppInitializer(() => new Promise<void>((resolve) => (finishInit = resolve))),
            provideRouter([{path: '', component: Page, providers: [providers]}]),
          ],
        });
        await timeout(0);

        expect(await modelContext.getTools()).toEqual([]);
        expect(modelContext.toolsReady).toBeFalse();

        finishInit();
        const appRef = await appRefPromise;
        await appRef.whenStable();
        await timeout(0);

        expect(await modelContext.getTools()).toEqual([
          jasmine.objectContaining({name: 'testTool'}),
        ]);
        expect(modelContext.toolsReady).toBeTrue();
        appRef.destroy();
      }),
    );

    it(
      'should not make agents wait for the tools of a route which is not rendered',
      withBody('<test-app></test-app>', async () => {
        const providers = provideExperimentalWebMcpTools([testTool]);

        const appRef = await bootstrapApplication(App, {
          providers: [
            provideRouter([
              {path: '', component: Page},
              {path: 'other', component: Page, providers: [providers]},
            ]),
          ],
        });
        await appRef.whenStable();
        await timeout(0);

        expect(await modelContext.getTools()).toEqual([]);
        expect(modelContext.toolsReady).toBeTrue();
        appRef.destroy();
      }),
    );

    it(
      'should not make agents wait for tools provided after the application bootstrapped',
      withBody('<test-app></test-app>', async () => {
        const appRef = await bootstrapApplication(App, {providers: [provideRouter([])]});

        provideExperimentalWebMcpTools([testTool]);

        expect(modelContext.toolsReady).toBeTrue();
        appRef.destroy();
      }),
    );

    it('should not throw when agents cannot be asked to wait', () => {
      spyOn(modelContext, 'waitForToolsUntil').and.throwError(
        new DOMException('Not allowed', 'NotAllowedError'),
      );
      expect(() => provideExperimentalWebMcpTools([testTool])).not.toThrow();

      Object.defineProperty(modelContext, 'waitForToolsUntil', {value: undefined});
      expect(() => provideExperimentalWebMcpTools([testTool])).not.toThrow();
    });
  });
});
