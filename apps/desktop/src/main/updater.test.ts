import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  initializeAutoUpdate,
  MANUAL_UPDATE_URL,
  STARTUP_CHECK_DELAY_MS,
  type AutoUpdateDependencies,
  type AutoUpdaterPort,
  type UpdateOutcome,
} from './updater';
import type { DesktopUpdateStatus } from '../common/desktop';

class FakeUpdater extends EventEmitter implements AutoUpdaterPort {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowDowngrade = true;
  channel: string | null = null;
  disableDifferentialDownload = false;
  logger: AutoUpdaterPort['logger'] = null;
  checkForUpdates = vi.fn(async () => null);
  downloadUpdate = vi.fn(async () => []);
  quitAndInstall = vi.fn();
}

function setup(
  overrides: Partial<AutoUpdateDependencies> = {},
  { runStartupCheck = true }: { runStartupCheck?: boolean } = {},
) {
  const updater = new FakeUpdater();
  const statuses: DesktopUpdateStatus[] = [];
  const showMessageBox = vi.fn(async () => ({ response: 1, checkboxChecked: false }));
  const openExternal = vi.fn(async () => undefined);
  const unref = vi.fn();
  const scheduleInterval = vi.fn(() => ({ unref }));
  const timeouts: Array<{ callback: () => void; delayMs: number }> = [];
  const scheduleTimeout = vi.fn((callback: () => void, delayMs: number) => {
    timeouts.push({ callback, delayMs });
    return { unref };
  });
  const controller = initializeAutoUpdate({
    isPackaged: true,
    platform: 'darwin',
    arch: 'arm64',
    env: {},
    currentVersion: '1.0.0',
    releaseChannel: 'stable',
    showMessageBox,
    openExternal,
    onStatusChange: (status) => statuses.push(status),
    updater,
    scheduleInterval,
    scheduleTimeout,
    ...overrides,
  });
  if (runStartupCheck) {
    // Most cases start from the first check; fire it and keep `timeouts` for retries.
    const startup = timeouts.shift();
    expect(startup?.delayMs).toBe(STARTUP_CHECK_DELAY_MS);
    startup!.callback();
  }
  return {
    controller,
    updater,
    statuses,
    showMessageBox,
    openExternal,
    scheduleInterval,
    scheduleTimeout,
    timeouts,
    unref,
  };
}

describe('desktop auto-update runtime', () => {
  // Unconditional: restoreMocks, unstubGlobals and unstubEnvs leave fake timers
  // installed, and Vitest fakes setImmediate by default — so a failed assertion
  // under fake timers would otherwise hang every later test in this file.
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits bounded check and download outcomes without provider error text', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-12T20:00:00Z'));
    const outcomes: UpdateOutcome[] = [];
    const { updater } = setup({ onOutcome: (outcome) => outcomes.push(outcome), now: () => Date.now() });
    vi.advanceTimersByTime(1_500);
    updater.emit('update-available', { version: 'private-version-is-not-telemetry' });
    vi.advanceTimersByTime(6_000);
    updater.emit('update-downloaded', { version: 'private-version-is-not-telemetry' });
    expect(outcomes).toEqual([
      { phase: 'check', result: 'available', durationMs: 1_500 },
      { phase: 'download', result: 'success', durationMs: 6_000 },
    ]);
  });

  it('waits ten minutes after launch before the first automatic check', () => {
    const { updater, statuses, timeouts } = setup({}, { runStartupCheck: false });

    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(statuses).toEqual([]);
    expect(timeouts.map((timeout) => timeout.delayMs)).toEqual([600_000]);

    timeouts[0]!.callback();
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(statuses).toEqual([{ kind: 'checking' }]);
  });

  it('still checks at once when asked before the startup delay ends', () => {
    const { controller, updater, timeouts } = setup({}, { runStartupCheck: false });

    controller.checkForUpdates();
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    // The delayed check finds the manual one in flight and does not start another.
    timeouts[0]!.callback();
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it('checks the stable channel after startup and every three hours without allowing downgrades', () => {
    const { controller, updater, statuses, scheduleInterval, unref } = setup();

    expect(controller.enabled).toBe(true);
    expect(updater.autoDownload).toBe(true);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    expect(updater.channel).toBe('stable');
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.disableDifferentialDownload).toBe(false);
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(statuses).toEqual([{ kind: 'checking' }]);
    expect(scheduleInterval).toHaveBeenCalledWith(expect.any(Function), 10_800_000);
    expect(unref).toHaveBeenCalledTimes(2);
  });

  it('moves to Faster immediately without allowing an older build to install', () => {
    const { controller, updater } = setup();
    updater.emit('update-not-available', { version: '1.0.0' });

    controller.setReleaseChannel('faster');

    expect(updater.channel).toBe('faster');
    expect(updater.allowDowngrade).toBe(false);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('surfaces progress without a dialog and installs a downloaded update on request', async () => {
    let finishPreparing!: () => void;
    const beforeInstall = vi.fn(() => new Promise<void>((resolve) => {
      finishPreparing = resolve;
    }));
    const { controller, updater, statuses, showMessageBox } = setup({ beforeInstall });

    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('download-progress', { percent: 52.4 });
    updater.emit('update-downloaded', { version: '1.1.0' });

    expect(statuses).toContainEqual({ kind: 'downloading' });
    expect(statuses).toContainEqual({ kind: 'downloading', percent: 52.4 });
    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.1.0' });
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(beforeInstall).not.toHaveBeenCalled();

    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(beforeInstall).toHaveBeenCalledOnce());
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    finishPreparing();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true));
  });

  it('asks to restart once a downloaded update finds the running build over a week old', async () => {
    const day = 24 * 60 * 60 * 1000;
    let clock = 10 * day;
    let tick!: () => void;
    const { updater, showMessageBox } = setup({
      currentBuildTime: 4 * day,
      now: () => clock,
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false });

    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    expect(showMessageBox).not.toHaveBeenCalled();

    clock = 11 * day + 1;
    tick();
    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Update ready',
      detail: 'Rally 1.1.0 has been downloaded. Restart now to finish updating?',
      buttons: ['Restart Now', 'Later'],
    }));
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true));
  });

  it('asks only once per downloaded version when the build is already stale', () => {
    const day = 24 * 60 * 60 * 1000;
    let tick!: () => void;
    const { updater, showMessageBox } = setup({
      currentBuildTime: 0,
      now: () => 30 * day,
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });

    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    tick();

    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('never prompts when the build time could not be read', () => {
    let tick!: () => void;
    const { updater, showMessageBox } = setup({
      currentBuildTime: Number.NaN,
      now: () => 30 * 24 * 60 * 60 * 1000,
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });

    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    tick();

    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it('keeps checking after a download and replaces the staged build with a newer one', async () => {
    let tick!: () => void;
    const { controller, updater, statuses } = setup({
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    const stagedStatuses = statuses.length;

    tick();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(updater.autoDownload).toBe(false);
    updater.emit('checking-for-update');
    updater.emit('update-available', { version: '1.2.0' });
    updater.emit('download-progress', { percent: 30 });
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledOnce());
    expect(updater.autoDownload).toBe(true);
    // The restart into 1.1.0 stays on offer while 1.2.0 downloads.
    expect(statuses.length).toBe(stagedStatuses);

    updater.emit('update-downloaded', { version: '1.2.0' });
    expect(statuses.slice(stagedStatuses)).toEqual([{ kind: 'downloaded', version: '1.2.0' }]);
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true));
  });

  it('does not fetch the staged build again or drop it when a background check fails', async () => {
    let tick!: () => void;
    const { updater, statuses, showMessageBox, timeouts } = setup({
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    tick();
    updater.emit('update-available', { version: '1.1.0' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.autoDownload).toBe(true);

    updater.checkForUpdates.mockRejectedValueOnce(new Error('feed unavailable'));
    tick();
    updater.emit('error', new Error('feed unavailable'));
    await new Promise((resolve) => setImmediate(resolve));

    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.1.0' });
    expect(showMessageBox).not.toHaveBeenCalled();
    expect(timeouts).toEqual([]);
  });

  it('falls back to the build Squirrel held when staging a newer one fails', async () => {
    let tick!: () => void;
    const { updater, statuses } = setup({
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    tick();
    updater.emit('update-available', { version: '1.2.0' });
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledOnce());
    updater.emit('update-downloaded', { version: '1.2.0' });

    updater.emit('error', new Error('Squirrel could not stage the archive'));
    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.1.0' });

    tick();
    updater.emit('update-available', { version: '1.2.0' });
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(2));
  });

  it('withdraws the restart offer when staging the first download fails', () => {
    const { updater, statuses } = setup();
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    updater.emit('error', new Error('Squirrel could not stage the archive'));

    expect(statuses.at(-1)).toEqual({ kind: 'idle' });
  });

  it('keeps the staged build when downloading a newer one runs out of retries', async () => {
    let tick!: () => void;
    const { updater, statuses, timeouts, showMessageBox } = setup({
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    updater.downloadUpdate.mockRejectedValue(new Error('download failed'));

    tick();
    updater.emit('update-available', { version: '1.2.0' });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await vi.waitFor(() => expect(timeouts).toHaveLength(attempt + 1));
      timeouts[attempt]!.callback();
    }
    await vi.waitFor(() => expect(updater.downloadUpdate).toHaveBeenCalledTimes(6));
    await new Promise((resolve) => setImmediate(resolve));

    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.1.0' });
    expect(showMessageBox).not.toHaveBeenCalled();
    tick();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(3);
  });

  it('withdraws the staged build at once when the channel changes during a background check', async () => {
    let tick!: () => void;
    const { controller, updater, statuses } = setup({
      scheduleInterval: (callback) => { tick = callback; return { unref: () => undefined }; },
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    tick();

    controller.setReleaseChannel('faster');
    expect(statuses.at(-1)).toEqual({ kind: 'idle' });
    expect(updater.autoInstallOnAppQuit).toBe(false);
    controller.installDownloadedUpdate();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);

    updater.emit('update-not-available', { version: '1.1.0' });
    await vi.waitFor(() => expect(updater.checkForUpdates).toHaveBeenCalledTimes(3));
    expect(updater.autoDownload).toBe(true);
    expect(statuses.at(-1)).toEqual({ kind: 'checking' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('keeps the app running when protected state cannot be prepared', async () => {
    const beforeInstall = vi.fn(async () => {
      throw new Error('session flush failed');
    });
    const onInstallFailed = vi.fn();
    const { controller, updater, showMessageBox } = setup({ beforeInstall, onInstallFailed });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    controller.installDownloadedUpdate();

    await vi.waitFor(() => {
      expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Couldn’t restart to update',
      }));
    });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    expect(onInstallFailed).toHaveBeenCalledOnce();
  });

  it('rolls back protected state and allows a retry when restart fails', async () => {
    const beforeInstall = vi.fn(async () => undefined);
    let finishRollback!: () => void;
    const onInstallFailed = vi.fn(() => new Promise<void>((resolve) => {
      finishRollback = resolve;
    }));
    const { controller, updater, showMessageBox } = setup({ beforeInstall, onInstallFailed });
    updater.quitAndInstall.mockImplementationOnce(() => {
      throw new Error('restart failed');
    });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    controller.installDownloadedUpdate();

    await vi.waitFor(() => expect(onInstallFailed).toHaveBeenCalledOnce());
    controller.installDownloadedUpdate();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();

    finishRollback();
    await vi.waitFor(() => {
      expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Couldn’t restart to update',
      }));
    });

    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
    expect(beforeInstall).toHaveBeenCalledTimes(2);
  });

  it('rolls back protected state when Squirrel fails to stage after quitAndInstall returned', async () => {
    const beforeInstall = vi.fn(async () => undefined);
    const onInstallFailed = vi.fn();
    const { controller, updater, showMessageBox, statuses } = setup({ beforeInstall, onInstallFailed });
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledOnce());
    // MacUpdater returns from quitAndInstall at once and reports staging later.
    updater.emit('error', new Error('Squirrel could not stage the archive'));

    await vi.waitFor(() => expect(onInstallFailed).toHaveBeenCalledOnce());
    await vi.waitFor(() => {
      expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Couldn’t restart to update',
      }));
    });
    expect(statuses.at(-1)).toEqual({ kind: 'idle' });

    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
  });

  it('does not install an update downloaded before the channel changed', async () => {
    const { controller, updater, statuses } = setup();
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });

    controller.setReleaseChannel('faster');
    await Promise.resolve();

    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toEqual({ kind: 'checking' });
    controller.installDownloadedUpdate();
    await new Promise((resolve) => setImmediate(resolve));
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('waits for an old-channel check to settle before checking the new feed', async () => {
    const { controller, updater, statuses } = setup();

    controller.setReleaseChannel('faster');
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();

    updater.emit('update-available', { version: '1.1.0' });
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
    await Promise.resolve();

    expect(updater.autoDownload).toBe(true);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toEqual({ kind: 'checking' });
  });

  it('discards an old-channel download and re-enables quit install only for the new channel', async () => {
    const { controller, updater, statuses, showMessageBox } = setup();
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('download-progress', { percent: 40 });

    controller.setReleaseChannel('faster');
    updater.emit('update-downloaded', { version: '1.1.0' });
    await Promise.resolve();

    expect(updater.autoInstallOnAppQuit).toBe(false);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(statuses.at(-1)).toEqual({ kind: 'checking' });
    expect(showMessageBox).not.toHaveBeenCalled();

    updater.emit('update-available', { version: '1.2.0' });
    updater.emit('update-downloaded', { version: '1.2.0' });
    expect(updater.autoInstallOnAppQuit).toBe(true);
    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.2.0' });
  });

  it('reports a manual no-update result and gates unpackaged builds', async () => {
    const { controller, updater, showMessageBox } = setup();
    updater.emit('update-not-available', { version: '1.0.0' });
    controller.checkForUpdates();
    updater.emit('update-not-available', { version: '1.0.0' });
    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'You are running the latest version',
    }));

    const disabledDialog = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
    const disabled = setup({
      isPackaged: false,
      showMessageBox: disabledDialog,
    }, { runStartupCheck: false }).controller;
    disabled.checkForUpdates();
    await Promise.resolve();
    expect(disabled.enabled).toBe(false);
    expect(disabledDialog).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Updates aren’t available in this build',
    }));
  });

  it.each([
    { platform: 'darwin' as const, arch: 'arm64', env: {}, linuxPackageType: undefined, url: MANUAL_UPDATE_URL },
    { platform: 'linux' as const, arch: 'x64', env: { APPIMAGE: '/home/me/Rally.AppImage' }, linuxPackageType: undefined, url: 'https://downloads.rallywith.ai/stable/linux/x64/Rally.AppImage' },
    { platform: 'linux' as const, arch: 'x64', env: {}, linuxPackageType: 'deb', url: 'https://downloads.rallywith.ai/stable/linux/x64/Rally.deb' },
  ])('retries failed downloads and offers the matching installer ($url)', async (runtime) => {
    const { updater, timeouts, showMessageBox, openExternal } = setup(runtime);
    showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false });
    updater.emit('update-available', { version: '1.1.0' });

    const expectedDelays = [3_000, 6_000, 12_000, 24_000, 48_000];
    for (const [index, expectedDelay] of expectedDelays.entries()) {
      updater.emit('error', new Error(`download failure ${index + 1}`));
      expect(timeouts[index]?.delayMs).toBe(expectedDelay);
      timeouts[index]!.callback();
      await Promise.resolve();
      await Promise.resolve();
    }
    updater.emit('error', new Error('download failure exhausted'));

    expect(timeouts).toHaveLength(5);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(5);
    await vi.waitFor(() => {
      expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
        message: 'Couldn’t update automatically',
        buttons: ['Download Latest', 'Later'],
      }));
      expect(openExternal).toHaveBeenCalledWith(runtime.url);
    });

    // Later duplicate errors cannot stack recovery prompts.
    updater.emit('error', new Error('late duplicate'));
    expect(showMessageBox).toHaveBeenCalledTimes(1);
  });

  it('does not retry ordinary check failures or duplicate their dialog', async () => {
    const { controller, updater, timeouts, showMessageBox } = setup();
    updater.emit('update-not-available', { version: '1.0.0' });
    updater.checkForUpdates.mockRejectedValueOnce(new Error('feed unavailable'));

    controller.checkForUpdates();
    updater.emit('error', new Error('feed unavailable'));
    await vi.waitFor(() => {
      expect(showMessageBox).toHaveBeenCalledTimes(1);
    });

    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Couldn’t check for updates',
    }));
    expect(timeouts).toEqual([]);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
  });
});

describe('Linux updates', () => {
  it.each(['AppImage', 'deb'])('downloads and explicitly installs a Linux %s update', async (format) => {
    const beforeInstall = vi.fn(async () => undefined);
    const { updater, controller, statuses } = setup({ platform: 'linux', arch: 'x64',
      env: format === 'AppImage' ? { APPIMAGE: '/home/me/Rally.AppImage' } : {},
      linuxPackageType: format === 'deb' ? 'deb' : undefined, beforeInstall });
    updater.emit('update-available', { version: '1.2.0' });
    updater.emit('download-progress', { percent: 50 });
    updater.emit('update-downloaded', { version: '1.2.0' });
    expect(statuses.at(-1)).toEqual({ kind: 'downloaded', version: '1.2.0' });
    expect(updater.autoInstallOnAppQuit).toBe(format === 'AppImage');
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true));
    expect(beforeInstall).toHaveBeenCalledOnce();
  });

  it.each(['check', 'download'])('keeps session protection when a background %s fails during preparation', async (work) => {
    let finishPreparation!: () => void;
    const beforeInstall = vi.fn(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    const onInstallFailed = vi.fn();
    const { updater, controller, showMessageBox, timeouts } = setup({
      platform: 'linux', arch: 'x64', linuxPackageType: 'deb', beforeInstall, onInstallFailed,
    });
    updater.emit('update-downloaded', { version: '1.2.0' });
    updater.emit(work === 'check' ? 'checking-for-update' : 'update-available', { version: '1.3.0' });
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(beforeInstall).toHaveBeenCalledOnce());

    updater.emit('error', new Error('background network failure'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(onInstallFailed).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
    if (work === 'download') expect(timeouts.at(-1)?.delayMs).toBe(3_000);

    finishPreparation();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledOnce());
    expect(onInstallFailed).not.toHaveBeenCalled();
  });

  it('does not install a superseded update after pending preparation resolves', async () => {
    let finishPreparation!: () => void;
    const beforeInstall = vi.fn(() => new Promise<void>((resolve) => { finishPreparation = resolve; }));
    const onInstallFailed = vi.fn();
    const { updater, controller, showMessageBox } = setup({ beforeInstall, onInstallFailed });
    updater.emit('update-downloaded', { version: '1.2.0' });
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(beforeInstall).toHaveBeenCalledOnce());
    controller.setReleaseChannel('faster');
    finishPreparation();
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
    expect(onInstallFailed).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('does not classify later background errors as installer failures if quit returns', async () => {
    const onInstallFailed = vi.fn();
    const { updater, controller, showMessageBox } = setup({ onInstallFailed });
    updater.emit('update-downloaded', { version: '1.2.0' });
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledOnce());
    updater.emit('checking-for-update');
    updater.emit('error', new Error('background check failed'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(onInstallFailed).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it('restores the session when a Linux installer emits an error and permits another attempt', async () => {
    const onInstallFailed = vi.fn(async () => undefined);
    const { updater, controller, showMessageBox } = setup({ platform: 'linux', arch: 'x64', linuxPackageType: 'deb', onInstallFailed });
    updater.emit('update-downloaded', { version: '1.2.0' });
    updater.quitAndInstall.mockImplementationOnce(() => { updater.emit('error', new Error('Authorization cancelled')); });
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: 'Couldn’t restart to update' })));
    expect(onInstallFailed).toHaveBeenCalledOnce();
    controller.installDownloadedUpdate();
    await vi.waitFor(() => expect(updater.quitAndInstall).toHaveBeenCalledTimes(2));
  });
});
