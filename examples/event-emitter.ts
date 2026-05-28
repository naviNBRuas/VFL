import { EventEmitter } from 'node:events';

import { fromEventEmitter } from '../src';

const emitter = new EventEmitter();
const listener = fromEventEmitter<string>(emitter, 'message');

listener.on('data', (value, index) => {
  console.log(index, value);
});

void listener.start();

setTimeout(() => {
  emitter.emit('message', 'hello from the emitter');
}, 100);