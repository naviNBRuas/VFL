import { createListener } from '../src';

const listener = createListener<number, { tick: [tick: number] }>((emit) => {
  emit('tick', 1);
  emit('data', 1, 0);
  emit('tick', 2);
  emit('data', 2, 1);
});

listener.on('tick', (tick) => {
  console.log('custom tick', tick);
});

listener.subscribe((value) => {
  console.log('value', value);
});

void listener.start();