'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const data = JSON.parse(fs.readFileSync('data/studies/precalculated/reversion/RDHL.json', 'utf8'));
const date = Object.keys(data.sessions).find(key => data.sessions[key].status === 'current');
assert.ok(date);
const context = {fetch: async () => ({ok:true, json:async () => ({current:true,data})}), console};
vm.createContext(context);
vm.runInContext(fs.readFileSync('reversion-study.js', 'utf8'), context);
const panel = {hidden:false, innerHTML:''};
let result;
context.showReversionStudy(panel, 'RDHL', date, data.sessions[date].source, value => {result = value;}).then(() => {
  assert.ok(result && Array.isArray(result.impulses));
  assert.ok(panel.innerHTML.includes('RDHL'));
  assert.ok(panel.innerHTML.includes('Alcanzan 50 %'));
  context.fetch = async () => ({ok:true,json:async () => ({current:false,data:null})});
  return context.showReversionStudy(panel, 'RDHL', date, null, value => {result = value;});
}).then(() => {
  assert.equal(result, null);
  assert.ok(panel.innerHTML.includes('desactualizado'));
  console.log('Reversion display checks passed');
}).catch(error => {console.error(error); process.exitCode = 1;});
