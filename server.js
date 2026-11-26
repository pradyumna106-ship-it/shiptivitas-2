import express from 'express';
import Database from 'better-sqlite3';

const app = express();

app.use(express.json());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  return next();
});

app.get('/', (req, res) => {
  return res.status(200).send({'message': 'SHIPTIVITY API. Read documentation to see API docs'});
});

// We are keeping one connection alive for the rest of the life application for simplicity
const db = new Database('./clients.db');

// Don't forget to close connection when server gets terminated
const closeDb = () => db.close();
process.on('SIGTERM', closeDb);
process.on('SIGINT', closeDb);

/**
 * Validate id input
 * @param {any} id
 */
const validateId = (id) => {
  if (Number.isNaN(id)) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Id can only be integer.',
      },
    };
  }
  const client = db.prepare('select * from clients where id = ? limit 1').get(id);
  if (!client) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Cannot find client with that id.',
      },
    };
  }
  return {
    valid: true,
  };
}

const VALID_STATUSES = ['backlog', 'in-progress', 'complete'];

/**
 * Validate status input
 * @param {any} status
 */
const validateStatus = (status) => {
  if (!VALID_STATUSES.includes(status)) {
    return {
      valid: false,
      messageObj: {
        'message': 'Invalid status provided.',
        'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
      },
    };
  }
  return {
    valid: true,
  };
};

/**
 * Validate priority input
 * @param {any} priority
 */
const validatePriority = (priority) => {
  if (Number.isNaN(priority) || !Number.isInteger(priority) || priority < 1) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid priority provided.',
      'long_message': 'Priority can only be positive integer.',
      },
    };
  }
  return {
    valid: true,
  }
}

/**
 * Parse positive integer parameter safely
 * @param {any} value
 */
const parsePositiveInt = (value) => {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return parseInt(value.trim(), 10);
  }
  return NaN;
};

/**
 * Get all of the clients. Optional filter 'status'
 * GET /api/v1/clients?status={status} - list all clients, optional parameter status: 'backlog' | 'in-progress' | 'complete'
 */
app.get('/api/v1/clients', (req, res) => {
  const status = req.query.status;
  if (status) {
    const { valid, messageObj } = validateStatus(status);
    if (!valid) {
      return res.status(400).send(messageObj);
    }
    const clients = db.prepare('select * from clients where status = ? order by priority asc, id asc').all(status);
    return res.status(200).send(clients);
  }
  const statement = db.prepare('select * from clients order by priority asc, id asc');
  const clients = statement.all();
  return res.status(200).send(clients);
});

/**
 * Get a client based on the id provided.
 * GET /api/v1/clients/{client_id} - get client by id
 */
app.get('/api/v1/clients/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }
  return res.status(200).send(db.prepare('select * from clients where id = ?').get(id));
});

/**
 * Update client information based on the parameters provided.
 * When status is provided, the client status will be changed
 * When priority is provided, the client priority will be changed with the rest of the clients accordingly
 * Note that priority = 1 means it has the highest priority (should be on top of the swimlane).
 * No client on the same status should not have the same priority.
 * This API should return list of clients on success
 *
 * PUT /api/v1/clients/{client_id} - change the status of a client
 *    Data:
 *      status (optional): 'backlog' | 'in-progress' | 'complete',
 *      priority (optional): integer,
 *
 */
app.put('/api/v1/clients/:id', (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }

  let { status, priority } = req.body;
  let clients = db.prepare('select * from clients order by priority asc, id asc').all();
  const client = clients.find(client => client.id === id);

  /* ---------- Update code below ----------*/
  if (status !== undefined) {
    const statusValidation = validateStatus(status);
    if (!statusValidation.valid) {
      return res.status(400).send(statusValidation.messageObj);
    }
  }

  let parsedPriority;
  if (priority !== undefined) {
    parsedPriority = parsePositiveInt(priority);
    const priorityValidation = validatePriority(parsedPriority);
    if (!priorityValidation.valid) {
      return res.status(400).send(priorityValidation.messageObj);
    }
  }

  const oldStatus = client.status;
  const targetStatus = status !== undefined ? status : oldStatus;

  const updateClientPosition = db.transaction(() => {
    const updatePriorityStmt = db.prepare('update clients set priority = ? where id = ?');
    const updateStatusAndPriorityStmt = db.prepare('update clients set status = ?, priority = ? where id = ?');

    const oldLaneClients = db
      .prepare('select * from clients where status = ? order by priority asc, id asc')
      .all(oldStatus);
    const remainingOldLane = oldLaneClients.filter(c => c.id !== id);

    if (targetStatus === oldStatus) {
      if (parsedPriority === undefined) {
        return;
      }
      const targetPriority = Math.min(Math.max(1, parsedPriority), oldLaneClients.length);
      if (targetPriority === client.priority) {
        return;
      }
      remainingOldLane.splice(targetPriority - 1, 0, client);
      remainingOldLane.forEach((laneClient, index) => {
        updatePriorityStmt.run(index + 1, laneClient.id);
      });
    } else {
      const targetLaneClients = db
        .prepare('select * from clients where status = ? order by priority asc, id asc')
        .all(targetStatus);
      const targetPriority = parsedPriority === undefined
        ? targetLaneClients.length + 1
        : Math.min(Math.max(1, parsedPriority), targetLaneClients.length + 1);

      remainingOldLane.forEach((laneClient, index) => {
        updatePriorityStmt.run(index + 1, laneClient.id);
      });

      targetLaneClients.splice(targetPriority - 1, 0, { ...client, status: targetStatus });
      targetLaneClients.forEach((laneClient, index) => {
        updateStatusAndPriorityStmt.run(targetStatus, index + 1, laneClient.id);
      });
    }
  });

  updateClientPosition();
  clients = db.prepare('select * from clients order by priority asc, id asc').all();

  return res.status(200).send(clients);
});

app.listen(3001);
console.log('app running on port ', 3001);
