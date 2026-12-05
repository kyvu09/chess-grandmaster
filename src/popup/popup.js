document.addEventListener('DOMContentLoaded', () => {
    const openSidePanelBtn = document.getElementById('open-sidepanel-btn');
    const toggleBtn = document.getElementById('toggle-btn');
    const resetBtn = document.getElementById('reset-btn');
    const autoMoveCheck = document.getElementById('auto-move-check');
    const hideVisualsCheck = document.getElementById('hide-visuals-check');
    const cModeCheck = document.getElementById('cmode-check');
    const visualsControl = document.getElementById('visuals-control');
    const statusText = document.getElementById('status-text');
    const engineStatus = document.getElementById('engine-status');

    // Speed Mode & 5-Tier Move Level Elements
    const speedModeSelect = document.getElementById('speed-mode-select');
    const selectionModeSelect = document.getElementById('selection-mode-select');
    const minDelayInput = document.getElementById('min-delay');
    const maxDelayInput = document.getElementById('max-delay');

    // Dot Opacity Elements
    const greenDotOpacityInput = document.getElementById('green-dot-opacity');
    const yellowDotOpacityInput = document.getElementById('yellow-dot-opacity');
    const greenDotValue = document.getElementById('green-dot-value');
    const yellowDotValue = document.getElementById('yellow-dot-value');

    // Default delay presets for the 3 speed modes (in ms)
    const DELAY_PRESETS = {
        gm: { min: 300, max: 800 },        // Bullet 1min (UI display only, actual is faster)
        master: { min: 1000, max: 2500 },  // Rapid 3-5min (default)
        analysis: { min: 3500, max: 5000 } // Deep Analysis
    };

    const VALID_SELECTION_MODES = ['very_high', 'high', 'medium', 'low', 'very_low'];

    // Load saved state
    chrome.storage.local.get([
        'solverEnabled',
        'autoMoveEnabled',
        'hideVisuals',
        'speedMode',
        'analysisSettings',
        'minDelay',
        'maxDelay',
        'cModeEnabled',
        'greenDotOpacity',
        'yellowDotOpacity'
    ], (result) => {
        if (result.solverEnabled) {
            updateUI(true);
        }
        if (result.autoMoveEnabled) {
            autoMoveCheck.checked = true;
        }

        // Load hideVisuals state (now independent of autoMove)
        if (result.hideVisuals) {
            hideVisualsCheck.checked = true;
        }

        // Load C-Mode state (default ON)
        cModeCheck.checked = result.cModeEnabled !== undefined ? result.cModeEnabled : true;

        // Load speed mode settings (migrate legacy speedMode='very_low' to master + selectionMode='very_low')
        const rawSpeedMode = result.speedMode || 'master';
        const savedMode = DELAY_PRESETS[rawSpeedMode] ? rawSpeedMode : 'master';
        speedModeSelect.value = savedMode;

        // Load 5-tier selectionMode from analysisSettings
        const savedAnalysis = result.analysisSettings || {};
        let savedSelection = savedAnalysis.selectionMode;
        if (!savedSelection && rawSpeedMode === 'very_low') {
            savedSelection = 'very_low';
        }
        if (savedSelection === 'best') savedSelection = 'very_high';
        if (!VALID_SELECTION_MODES.includes(savedSelection)) {
            savedSelection = 'very_high';
        }
        if (selectionModeSelect) {
            selectionModeSelect.value = savedSelection;
        }
        if (rawSpeedMode === 'very_low') {
            chrome.storage.local.set({
                speedMode: 'master',
                analysisSettings: { ...savedAnalysis, selectionMode: savedSelection }
            });
        }

        // Load delay values (use saved or default for mode)
        const presets = DELAY_PRESETS[savedMode] || DELAY_PRESETS.master;
        minDelayInput.value = result.minDelay ?? presets.min;
        maxDelayInput.value = result.maxDelay ?? presets.max;

        // Load dot opacity values (stored as 0.0 - 1.0, displayed as 0% - 100%)
        const greenPct = Math.round((result.greenDotOpacity !== undefined ? result.greenDotOpacity : 0.4) * 100);
        const yellowPct = Math.round((result.yellowDotOpacity !== undefined ? result.yellowDotOpacity : 0.35) * 100);
        greenDotOpacityInput.value = greenPct;
        yellowDotOpacityInput.value = yellowPct;
        greenDotValue.textContent = `${greenPct}%`;
        yellowDotValue.textContent = `${yellowPct}%`;
    });

    // Query real Engine Status from background service worker
    function refreshEngineStatus() {
        chrome.runtime.sendMessage({ type: 'GET_ENGINE_STATUS' }, (res) => {
            if (chrome.runtime.lastError || !res || !res.status) {
                engineStatus.textContent = "Ready (MultiPV 5)";
                engineStatus.className = "status-value active";
                return;
            }
            const st = res.status;
            const mpv = st.appliedOptions?.MultiPV || 5;
            if (st.state === 'idle') {
                engineStatus.textContent = `Ready • MultiPV ${mpv}`;
                engineStatus.className = "status-value active";
            } else if (st.state === 'searching' || st.state === 'stopping') {
                engineStatus.textContent = `Analyzing • MultiPV ${mpv}`;
                engineStatus.className = "status-value loading";
            } else if (st.state === 'initializing' || st.state === 'uninitialized') {
                engineStatus.textContent = "Initializing WASM...";
                engineStatus.className = "status-value loading";
            } else {
                engineStatus.textContent = "Engine Error";
                engineStatus.className = "status-value inactive";
            }
        });
    }
    refreshEngineStatus();

    // Open Chrome Side Panel (must be triggered directly from user click gesture)
    if (openSidePanelBtn) {
        openSidePanelBtn.addEventListener('click', async () => {
            try {
                const win = await chrome.windows.getCurrent();
                if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
                    await chrome.sidePanel.open({ windowId: win.id });
                    window.close();
                } else {
                    alert('Trình duyệt hiện tại chưa hỗ trợ Chrome Side Panel API.');
                }
            } catch (err) {
                console.error('Failed to open side panel:', err);
            }
        });
    }

    toggleBtn.addEventListener('click', () => {
        chrome.storage.local.get(['solverEnabled'], (result) => {
            const newState = !result.solverEnabled;
            chrome.storage.local.set({ solverEnabled: newState }, () => {
                updateUI(newState);
                notifyContentScript({ type: "TOGGLE_SOLVER", enabled: newState });
            });
        });
    });

    resetBtn.addEventListener('click', () => {
        resetBtn.textContent = "♻️ Rebooting...";
        resetBtn.classList.add('rebooting');
        notifyContentScript({ type: "RESET_SOLVER" });

        setTimeout(() => {
            resetBtn.textContent = "↺ Reset Solver";
            resetBtn.classList.remove('rebooting');
        }, 1000);
    });

    autoMoveCheck.addEventListener('change', (e) => {
        const isAuto = e.target.checked;

        chrome.storage.local.set({
            autoMoveEnabled: isAuto
        }, () => {
            notifyContentScript({ type: "TOGGLE_AUTO_MOVE", enabled: isAuto });
        });
    });

    hideVisualsCheck.addEventListener('change', (e) => {
        const isHidden = e.target.checked;
        chrome.storage.local.set({ hideVisuals: isHidden }, () => {
            notifyContentScript({ type: "TOGGLE_VISUALS", hidden: isHidden });
        });
    });

    cModeCheck.addEventListener('change', (e) => {
        const isCMode = e.target.checked;
        chrome.storage.local.set({ cModeEnabled: isCMode }, () => {
            notifyContentScript({ type: "TOGGLE_C_MODE", enabled: isCMode });
        });
    });

    // Dot Opacity Sliders (live update)
    const updateDotOpacity = () => {
        const greenPct = parseInt(greenDotOpacityInput.value, 10);
        const yellowPct = parseInt(yellowDotOpacityInput.value, 10);
        const greenOpacity = (isNaN(greenPct) ? 40 : greenPct) / 100;
        const yellowOpacity = (isNaN(yellowPct) ? 35 : yellowPct) / 100;

        greenDotValue.textContent = `${Math.round(greenOpacity * 100)}%`;
        yellowDotValue.textContent = `${Math.round(yellowOpacity * 100)}%`;

        chrome.storage.local.set({
            greenDotOpacity: greenOpacity,
            yellowDotOpacity: yellowOpacity
        }, () => {
            notifyContentScript({
                type: "UPDATE_DOT_OPACITY",
                greenOpacity,
                yellowOpacity
            });
        });
    };

    greenDotOpacityInput.addEventListener('input', updateDotOpacity);
    yellowDotOpacityInput.addEventListener('input', updateDotOpacity);

    // Speed Mode Change
    speedModeSelect.addEventListener('change', (e) => {
        const mode = e.target.value;
        const presets = DELAY_PRESETS[mode] || DELAY_PRESETS.master;

        // Update inputs with new presets
        minDelayInput.value = presets.min;
        maxDelayInput.value = presets.max;

        // Save and notify
        chrome.storage.local.set({
            speedMode: mode,
            minDelay: presets.min,
            maxDelay: presets.max
        }, () => {
            notifyContentScript({
                type: "UPDATE_DELAY_SETTINGS",
                speedMode: mode,
                minDelay: presets.min,
                maxDelay: presets.max
            });
        });
    });

    // 5-Tier Move Level Change (synced with Side Panel via analysisSettings)
    if (selectionModeSelect) {
        selectionModeSelect.addEventListener('change', (e) => {
            const selectionMode = VALID_SELECTION_MODES.includes(e.target.value)
                ? e.target.value
                : 'very_high';

            chrome.storage.local.get(['analysisSettings'], (res) => {
                const updated = { ...(res.analysisSettings || {}), selectionMode };
                chrome.storage.local.set({ analysisSettings: updated }, () => {
                    notifyContentScript({
                        type: "UPDATE_SELECTION_MODE",
                        selectionMode
                    });
                });
            });
        });
    }

    // Delay Input Changes (custom values)
    const saveDelaySettings = () => {
        const minDelay = parseInt(minDelayInput.value) || 500;
        const maxDelay = parseInt(maxDelayInput.value) || 1500;

        chrome.storage.local.set({ minDelay, maxDelay }, () => {
            notifyContentScript({
                type: "UPDATE_DELAY_SETTINGS",
                minDelay,
                maxDelay
            });
        });
    };

    minDelayInput.addEventListener('change', saveDelaySettings);
    maxDelayInput.addEventListener('change', saveDelaySettings);

    function updateUI(enabled) {
        if (enabled) {
            statusText.textContent = "Active";
            statusText.classList.remove('inactive');
            statusText.classList.add('active');

            toggleBtn.textContent = "Deactivate Solver";
            toggleBtn.classList.add('active-state');
        } else {
            statusText.textContent = "Inactive";
            statusText.classList.remove('active');
            statusText.classList.add('inactive');

            toggleBtn.textContent = "Activate Solver";
            toggleBtn.classList.remove('active-state');
        }
    }

    // enableVisualsControl removed - Hide Visuals now works independently

    function notifyContentScript(message) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (tabs[0]?.id) {
                chrome.tabs.sendMessage(tabs[0].id, message, (response) => {
                    if (chrome.runtime.lastError) {
                        console.log("Solver: Message failed (Content Script not ready?)", chrome.runtime.lastError.message);
                    }
                });
            }
        });
    }
});
