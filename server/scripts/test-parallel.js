'use strict';

/**
 * Run the server tests with several files at the same time, each file in its own process: no file depends on what
 * another one left behind, and the result doesn't depend on the order. Used by the CI; `npm test` runs them one by one.
 *
 *   npm run test:parallel                       all the files
 *   npm run test:parallel -- test/storage       the files of a folder (or single files)
 *   TEST_JOBS=4 npm run test:parallel           files at the same time (default: the processors + 2, the tests mostly wait)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MOCHA = require.resolve('mocha/bin/mocha.js');
const FILE_TIMEOUT = 5 * 60 * 1000;     // ms: a file that doesn't end is stopped and failed
const SKIPPED = new Set(['.simulator', 'helpers', 'node_modules']);

function testFiles(target) {
    if (!fs.statSync(target).isDirectory()) {
        return [target];
    }
    return fs.readdirSync(target, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(target, entry.name);
        if (entry.isDirectory()) {
            return SKIPPED.has(entry.name) ? [] : testFiles(file);
        }
        return entry.name.endsWith('.js') ? [file] : [];
    });
}

function runFile(file) {
    return new Promise(resolve => {
        const start = Date.now();
        const child = spawn(process.execPath, [MOCHA, '--timeout', '10000', file], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        let expired = false;
        child.stdout.on('data', data => { output += data; });
        child.stderr.on('data', data => { output += data; });
        const timer = setTimeout(() => {
            expired = true;
            child.kill('SIGKILL');
        }, FILE_TIMEOUT);
        const end = (code, error) => {
            clearTimeout(timer);
            const count = (name) => Number((output.match(new RegExp(`^  (\\d+) ${name}`, 'm')) || [])[1] || 0);
            // without the summary of mocha the tests did not run to the end, whatever the exit code
            const complete = /^  \d+ passing/m.test(output);
            if (expired || error || !complete) {
                output += `\n${path.relative(ROOT, file)}: ${expired ? 'stopped, it did not end' : error || 'ended before the end of its tests'}\n`;
            }
            resolve({ file, output, ok: code === 0 && complete && !expired, ms: Date.now() - start, passing: count('passing'), failing: count('failing'), pending: count('pending') });
        };
        child.on('error', err => end(1, err.message));
        child.on('close', code => end(code));
    });
}

async function main() {
    const targets = process.argv.slice(2).map(arg => path.resolve(arg));
    const files = (targets.length ? targets : [path.join(ROOT, 'test')]).flatMap(testFiles).sort();
    if (!files.length) {
        throw new Error('no test files found');
    }
    const jobs = Number(process.env.TEST_JOBS) || os.availableParallelism() + 2;
    const start = Date.now();
    const results = [];
    const queue = files.slice();
    await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, async () => {
        while (queue.length) {
            const result = await runFile(queue.shift());
            results.push(result);
            console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${path.relative(ROOT, result.file)} (${(result.ms / 1000).toFixed(1)} s)`);
        }
    }));
    const failed = results.filter(result => !result.ok);
    failed.forEach(result => console.log(`\n===== ${path.relative(ROOT, result.file)}\n${result.output}`));
    const sum = (name) => results.reduce((total, result) => total + result[name], 0);
    console.log(`\n${sum('passing')} passing, ${sum('pending')} pending, ${sum('failing')} failing in ${files.length} files, ` +
        `${Math.round((Date.now() - start) / 1000)} s with ${jobs} jobs`);
    if (failed.length) {
        console.log(`Failed: ${failed.map(result => path.relative(ROOT, result.file)).join(', ')}`);
        process.exitCode = 1;
    }
}

main().catch(err => {
    console.error(err.message || err);
    process.exitCode = 1;
});
