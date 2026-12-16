// [Personality] Persona tab: browse, load, compare, import and capture
// personality records (docs/personality.md). Wired by src/ui-personality-panel.js.
export function renderPersonalityTab() {
    return `<div id="tab-personality" class="tab-pane">
                <div class="section-header expanded" data-section="personality-library">Personality Library</div>
                <div class="section-content">
                    <div style="font-size:10px;color:#778899;margin-bottom:8px;line-height:1.4;">
                        Seed the field with a stored personality — a Weeks on Fire character, a Jokesters user impersonation, or your own record.
                        Illustrative storytelling, not a psychological or clinical assessment.
                    </div>
                    <div class="control-group">
                        <label for="personality-human-select" data-tooltip="Seeds the main field (avatar A). Organic, Cyber, Connectome and Heatmap all draw this side.">Human side (avatar A)</label>
                        <div style="display:flex;gap:6px;margin-top:4px;">
                            <select id="personality-human-select" style="flex:1;min-width:0;"></select>
                            <button id="btn-personality-load-human" type="button" style="flex:0 0 auto;width:auto;">Load</button>
                        </div>
                    </div>
                    <div class="control-group">
                        <label for="personality-partner-select" data-tooltip="Plays as the SynaptiX partner (AI side), shown in style 4.">Partner side (SynaptiX AI)</label>
                        <div style="display:flex;gap:6px;margin-top:4px;">
                            <select id="personality-partner-select" style="flex:1;min-width:0;"></select>
                            <button id="btn-personality-load-partner" type="button" style="flex:0 0 auto;width:auto;">Load</button>
                        </div>
                    </div>
                    <div class="control-group" style="display:flex;gap:6px;">
                        <button id="btn-personality-compare" type="button" style="flex:2;" data-tooltip="Load both sides and switch to SynaptiX (style 4).">⇄ Compare in SynaptiX</button>
                        <button id="btn-personality-clear" type="button" style="flex:1;">Clear</button>
                    </div>
                    <div class="control-group" style="display:flex;align-items:center;gap:8px;">
                        <input type="checkbox" id="personality-sustain" checked style="width:auto;">
                        <label for="personality-sustain" style="margin:0;cursor:pointer;" data-tooltip="Keep re-exciting the loaded personality's lobes and hotspots at its rhythm, so the field holds its shape instead of decaying back to the default.">Sustain personality</label>
                    </div>
                    <div id="personality-details" style="font-size:10px;line-height:1.45;color:#aabbcc;border:1px solid #334455;border-radius:4px;padding:6px;margin-top:4px;min-height:40px;"></div>
                    <div id="personality-status" style="font-size:10px;color:#00ffaa;margin-top:6px;min-height:12px;"></div>
                </div>

                <div class="section-header" data-section="personality-exchange">Import / Capture</div>
                <div class="section-content">
                    <div style="font-size:10px;color:#778899;margin-bottom:8px;line-height:1.4;">
                        Import accepts personality records, a weeks_on_fire <code>characters.json</code>, or a Jokesters profile export.
                        Imported and captured records stay in this browser.
                    </div>
                    <div class="control-group" style="display:flex;gap:6px;">
                        <button id="btn-personality-import" type="button" style="flex:1;">↓ Import JSON</button>
                        <button id="btn-personality-export" type="button" style="flex:1;" data-tooltip="Download the human-side selection as a record">↑ Export Selected</button>
                        <input id="personality-import-file" type="file" accept=".json,.nwpersona,application/json" style="display:none;">
                    </div>
                    <div class="control-group">
                        <label for="personality-capture-name">Capture current field as…</label>
                        <div style="display:flex;gap:6px;margin-top:4px;">
                            <input id="personality-capture-name" type="text" maxlength="80" placeholder="Name" style="flex:1;min-width:0;">
                            <button id="btn-personality-capture" type="button" style="flex:0 0 auto;width:auto;" data-tooltip="Snapshot the live human field and neuromodulator settings into a new record">Capture</button>
                        </div>
                    </div>
                    <div class="control-group" style="display:flex;gap:6px;">
                        <button id="btn-personality-forget" type="button" style="flex:1;" data-tooltip="Remove imported and captured records from this browser">Forget imported</button>
                    </div>
                </div>
            </div>`;
}
