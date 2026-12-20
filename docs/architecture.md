# Architecture notes

The system has four runtime pieces:

- React dashboard
- Express API and Socket.IO hub
- Redis for lock and lease keys
- PostgreSQL for inventory, fencing counters, purchases, and events

Workers A, B, and C live in the backend process. They are independently started, stopped, crashed, and restarted. Every acquire, renew, release, and task execution goes through the lock service and Redis. The dashboard never marks a lock as acquired unless the API reports a successful Redis `SET NX PX`.

See the root README for the full design, API, and operating instructions.
