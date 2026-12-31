// @ts-check
// Extracted from main.js — Neurofeedback Training Mode wiring.
import { TrainingEngine } from './training-engine.js';
import { setupTrainingPanel } from './ui-training-panel.js';

/**
 * @param {Pick<import('./app-context.js').AppContext, 'renderer'|'player'|'audioReactor'|'synaptixEngine'|'keymap'>} app
 * @param {import('./bci/bci-session.js').BCISession|null} bciSession
 */
export function setupTrainingIntegration({ renderer, player, audioReactor, synaptixEngine, keymap }, bciSession) {
    const trainingEngine = new TrainingEngine(renderer, audioReactor, synaptixEngine, player, bciSession);
    player.trainingEngine = trainingEngine;

    setupTrainingPanel(trainingEngine);

    // Keyboard demo baseline: each built-in course plays without any hardware or
    // mouse interaction — press its digit (src/keymap.js) to start the course and
    // drive its metric straight into the target band via the lerp/param pipeline.
    keymap.on('training', ({ course: courseId }) => {
        const course = trainingEngine.getCourse(courseId);
        if (!course) return;
        trainingEngine.startCourse(course.id);
        for (const [key, value] of Object.entries(course.demoParams || {})) {
            player.startLerp({ key, value, duration: 1.5, ease: 'sineInOut' });
        }
        console.log(`[Training] Keyboard demo baseline triggered for '${course.name}'`);
    });

    return trainingEngine;
}
