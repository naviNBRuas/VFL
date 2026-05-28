import { fromAsyncIterable } from '../src';

async function* source() {
  yield 'alpha';
  yield 'beta';
  yield 'gamma';
}

const listener = fromAsyncIterable(source());
listener.subscribe((value, index) => {
  console.log(index, value);
});

void listener.start();