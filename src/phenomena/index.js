// @ts-check
// [Neuro-Weaver] The built-in phenomenon presets (./presets/*.json, schema in
// ./schema.js, reference docs/phenomena.md). Each one becomes a routine event
// type of the same name, e.g. { type: 'melatonin', intensity, duration }.
//
// Adding a phenomenon = add presets/<id>.json and one import line below.
// tests/test_routine_engine.js fails if a preset file is not listed here, if
// a preset fails the schema, or if it drives a param no renderer has.
import acetylcholine from './presets/acetylcholine.json' with { type: 'json' };
import adrenaline from './presets/adrenaline.json' with { type: 'json' };
import atp_depletion from './presets/atp_depletion.json' with { type: 'json' };
import cellular_apoptosis from './presets/cellular_apoptosis.json' with { type: 'json' };
import cellular_memory from './presets/cellular_memory.json' with { type: 'json' };
import cellular_senescence from './presets/cellular_senescence.json' with { type: 'json' };
import cognitive_dissonance from './presets/cognitive_dissonance.json' with { type: 'json' };
import cognitive_load from './presets/cognitive_load.json' with { type: 'json' };
import cortical_thickness from './presets/cortical_thickness.json' with { type: 'json' };
import csd from './presets/csd.json' with { type: 'json' };
import dendritic_growth from './presets/dendritic_growth.json' with { type: 'json' };
import dopamine from './presets/dopamine.json' with { type: 'json' };
import dynamic_topology from './presets/dynamic_topology.json' with { type: 'json' };
import endocannabinoid from './presets/endocannabinoid.json' with { type: 'json' };
import endorphin from './presets/endorphin.json' with { type: 'json' };
import environmental_noise from './presets/environmental_noise.json' with { type: 'json' };
import environmental_turbulence from './presets/environmental_turbulence.json' with { type: 'json' };
import flow_state from './presets/flow_state.json' with { type: 'json' };
import gaba from './presets/gaba.json' with { type: 'json' };
import gsr_sync from './presets/gsr_sync.json' with { type: 'json' };
import hrv_sync from './presets/hrv_sync.json' with { type: 'json' };
import hypothermia from './presets/hypothermia.json' with { type: 'json' };
import long_term_potentiation from './presets/long_term_potentiation.json' with { type: 'json' };
import melatonin from './presets/melatonin.json' with { type: 'json' };
import memory_formation from './presets/memory_formation.json' with { type: 'json' };
import microglia_pruning from './presets/microglia_pruning.json' with { type: 'json' };
import neural_pruning from './presets/neural_pruning.json' with { type: 'json' };
import neuro_genesis from './presets/neuro_genesis.json' with { type: 'json' };
import neuroplasticity from './presets/neuroplasticity.json' with { type: 'json' };
import neuroplasticity_decay from './presets/neuroplasticity_decay.json' with { type: 'json' };
import neurotransmitter_depletion from './presets/neurotransmitter_depletion.json' with { type: 'json' };
import noradrenaline from './presets/noradrenaline.json' with { type: 'json' };
import oxytocin from './presets/oxytocin.json' with { type: 'json' };
import psychedelic_trip from './presets/psychedelic_trip.json' with { type: 'json' };
import pulse_saturation_surge from './presets/pulse_saturation_surge.json' with { type: 'json' };
import serotonin from './presets/serotonin.json' with { type: 'json' };
import signal_trails from './presets/signal_trails.json' with { type: 'json' };
import sleep_spindles from './presets/sleep_spindles.json' with { type: 'json' };
import synapse_kinetics from './presets/synapse_kinetics.json' with { type: 'json' };
import visual_cortex_fatigue from './presets/visual_cortex_fatigue.json' with { type: 'json' };
import visual_cortex_filter from './presets/visual_cortex_filter.json' with { type: 'json' };
import web_traffic from './presets/web_traffic.json' with { type: 'json' };

/** @type {ReadonlyArray<import('./play.js').PhenomenonPreset>} */
export const PHENOMENON_PRESETS = Object.freeze(/** @type {any[]} */ ([
    acetylcholine,
    adrenaline,
    atp_depletion,
    cellular_apoptosis,
    cellular_memory,
    cellular_senescence,
    cognitive_dissonance,
    cognitive_load,
    cortical_thickness,
    csd,
    dendritic_growth,
    dopamine,
    dynamic_topology,
    endocannabinoid,
    endorphin,
    environmental_noise,
    environmental_turbulence,
    flow_state,
    gaba,
    gsr_sync,
    hrv_sync,
    hypothermia,
    long_term_potentiation,
    melatonin,
    memory_formation,
    microglia_pruning,
    neural_pruning,
    neuro_genesis,
    neuroplasticity,
    neuroplasticity_decay,
    neurotransmitter_depletion,
    noradrenaline,
    oxytocin,
    psychedelic_trip,
    pulse_saturation_surge,
    serotonin,
    signal_trails,
    sleep_spindles,
    synapse_kinetics,
    visual_cortex_fatigue,
    visual_cortex_filter,
    web_traffic,
]));
