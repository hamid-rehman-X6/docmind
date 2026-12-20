import Fastify from 'fastify';

const app = Fastify({ logger: true });

app.get('/', async () => ({ message: 'Hello from DocMind API' }));

await app.listen({ host: '127.0.0.1', port: 3001 });
