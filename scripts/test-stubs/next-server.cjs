// Test stub for "next/server": collects after() callbacks so the test can await them.
exports.after = (fn) => { (globalThis.__AFTER__ ||= []).push(Promise.resolve().then(fn)) }
