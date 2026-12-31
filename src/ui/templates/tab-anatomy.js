// [Neuro-Weaver] Anatomy tab: a loaded cortex, parcellation or recording (src/ui-anatomy-panel.js).
export function renderAnatomyTab() {
    return `<div id="tab-anatomy" class="tab-pane">
                <div class="section-header expanded" data-section="anatomy-source">Source</div>
                <div class="section-content">
                    <label>Brain
                        <select id="anatomy-source">
                            <option value="procedural">Procedural (built in)</option>
                            <option value="sample">MNI152 average brain, 100 regions (0.5 MB)</option>
                            <option value="files">Files from this device…</option>
                        </select>
                    </label>
                    <label id="anatomy-drop" class="anatomy-drop">Drop files here, or choose them
                        <input id="anatomy-file" type="file" multiple accept=".nii,.gz,.glb,.tsv,.csv,.txt,.lut,.json">
                    </label>
                    <div class="session-privacy">.glb surface · .nii or .nii.gz parcellation or 4D recording · .tsv, .csv, .txt or .json region names. <strong>Files are read in this browser and never leave it.</strong></div>
                    <div id="anatomy-progress" class="anatomy-progress" hidden><progress max="1"></progress><button type="button">Cancel</button></div>
                    <div id="anatomy-status" class="session-status" role="status"></div>
                    <div id="anatomy-orientation" hidden>
                        <div id="anatomy-views" class="anatomy-views"></div>
                        <div class="session-privacy">L and R are the subject's own left and right. Check them against your file.</div>
                        <label id="anatomy-axes-row">Axes of the surface file <select id="anatomy-axes"></select></label>
                    </div>
                    <div id="anatomy-parts"></div>
                </div>

                <div class="section-header" data-section="anatomy-regions">Region Table</div>
                <div class="section-content" id="anatomy-regions"></div>

                <div class="section-header" data-section="anatomy-recording">Recording</div>
                <div class="section-content" id="anatomy-recording"></div>

                <div class="session-privacy">Illustrative, not diagnostic. The activity is a stylised simulation, or a recording stretched to fit it.</div>
            </div>`;
}
