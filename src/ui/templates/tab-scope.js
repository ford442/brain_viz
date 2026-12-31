// [Neuro-Weaver] Scope tab: region statistics of the simulated field (src/ui-scope-panel.js).
export function renderScopeTab() {
    return `<div id="tab-scope" class="tab-pane">
                <div class="section-header expanded" data-section="scope-traces">Region Traces</div>
                <div class="section-content">
                    <div class="scope-controls">
                        <label>View
                            <select id="scope-view">
                                <option value="traces">Traces</option>
                                <option value="spectrum">Spectrum</option>
                            </select>
                        </label>
                        <label>Statistic
                            <select id="scope-stat">
                                <option value="mean">Mean</option>
                                <option value="variance">Variance</option>
                                <option value="peak">Peak</option>
                                <option value="active">Active fraction</option>
                            </select>
                        </label>
                        <label>Regions
                            <select id="scope-grouping">
                                <option value="lobes">Lobes</option>
                                <option value="labels">Atlas labels</option>
                            </select>
                        </label>
                    </div>
                    <div class="scope-plot">
                        <div id="scope-rows" class="scope-rows"></div>
                        <canvas id="scope-canvas" class="scope-canvas" role="img" aria-label="Region statistics over simulated time"></canvas>
                    </div>
                    <div id="scope-axis" class="session-status"></div>
                    <div class="scope-legend"><span class="scope-key human"></span>human field <span class="scope-key ai"></span>AI field</div>
                    <div id="scope-readout" class="session-status" aria-live="off">Point at a region to light it up in the 3D view.</div>
                </div>

                <div class="section-header expanded" data-section="scope-correlation">Region Correlation</div>
                <div class="section-content">
                    <canvas id="scope-matrix" class="scope-matrix" role="img" aria-label="Correlation between regions of the human field"></canvas>
                    <div class="scope-legend"><span class="scope-key negative"></span>−1 <span class="scope-key neutral"></span>0 <span class="scope-key positive"></span>+1</div>
                    <div id="scope-matrix-readout" class="session-status" aria-live="off">Pearson correlation of the traces above. Point at a cell for its value.</div>
                </div>

                <button id="btn-scope-csv" type="button" disabled>Export CSV</button>
                <div class="session-privacy">Statistics of a stylised simulation, by the regions of the atlas it runs on. Not a measurement of any brain, and not diagnostic.</div>
            </div>`;
}
