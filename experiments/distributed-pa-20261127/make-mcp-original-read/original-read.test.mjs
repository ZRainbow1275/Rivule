import test from 'node:test';
import assert from 'node:assert/strict';
import {planOriginalRead as plan,reconcileOriginalRead as read} from './original-read.mjs';
import {run} from './test-cases.mjs';
for(const [name,fn] of run(plan,read,assert))test(name,fn);
