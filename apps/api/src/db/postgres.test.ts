import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  isLocalHost,
  buildSslConfig,
  buildPoolConfig,
  resolveCloudSqlRuntimeConfig,
  ensureAdminPool,
  createAdminPostgresClient,
  closeAdminPostgresPools,
  closePostgresPool,
  withAdminAdvisoryLock,
  checkPostgresHealth,
  pgPool,
  db,
} from './postgres';


function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => void | Promise<void>
): void | Promise<void> {
  const previous: Record<string, string | undefined> = {};

  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];

    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  const restore = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  try {
    const result = fn();

    if (result && typeof (result as Promise<void>).then === 'function') {
      return (result as Promise<void>).finally(restore);
    }

    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}


afterEach(async () => {
  await closePostgresPool();
});

describe('isLocalHost', () => {
  it('identifies localhost, 127.0.0.1, ::1, and unix domain sockets as local', () => {
    assert.equal(isLocalHost('localhost'), true);
    assert.equal(isLocalHost('LOCALHOST'), true);
    assert.equal(isLocalHost('127.0.0.1'), true);
    assert.equal(isLocalHost('::1'), true);
    assert.equal(isLocalHost('/cloudsql/inventix-515105:asia-south1:inventix-db'), true);
  });

  it('identifies remote IP addresses and hostnames as non-local', () => {
    assert.equal(isLocalHost('34.93.10.20'), false);
    assert.equal(isLocalHost('postgres.asia-south1.internal'), false);
    assert.equal(isLocalHost('10.128.0.5'), false);
    assert.equal(isLocalHost(undefined), false);
  });
});

describe('buildSslConfig', () => {
  it('defaults to SSL disabled for localhost/Cloud SQL Auth Proxy when not explicitly set', () => {
    withEnv(
      {
        SQL_SSL: undefined,
        SQL_SSL_CA: undefined,
        SQL_SSL_REJECT_UNAUTHORIZED: undefined,
        NODE_ENV: 'development',
      },
      () => {
        assert.equal(buildSslConfig('localhost'), false);
        assert.equal(buildSslConfig('127.0.0.1'), false);
        assert.equal(buildSslConfig('/cloudsql/instance'), false);
      }
    );
  });

  it('defaults to SSL enabled for remote Cloud SQL hosts', () => {
    withEnv(
      {
        SQL_SSL: undefined,
        SQL_SSL_CA: undefined,
        SQL_SSL_REJECT_UNAUTHORIZED: undefined,
        NODE_ENV: 'development',
      },
      () => {
        assert.equal(buildSslConfig('34.93.10.20'), true);
      }
    );
  });

  it('explicitly disables SSL when SQL_SSL=false in development even for remote hosts', () => {
    withEnv({ SQL_SSL: 'false', NODE_ENV: 'development' }, () => {
      assert.equal(buildSslConfig('34.93.10.20'), false);
    });
  });

  it('strictly rejects SQL_SSL=false in production', () => {
    withEnv({ SQL_SSL: 'false', NODE_ENV: 'production' }, () => {
      assert.throws(
        () => buildSslConfig('34.93.10.20'),
        /SQL_SSL cannot be set to "false" in production/
      );
    });
  });

  it('explicitly enables SSL when SQL_SSL=true even for localhost', () => {
    withEnv({ SQL_SSL: 'true', NODE_ENV: 'development' }, () => {
      assert.equal(buildSslConfig('localhost'), true);
    });
  });

  it('loads valid CA certificate file from SQL_SSL_CA', () => {
    const tempCaPath = path.resolve(__dirname, 'test-dummy-ca.pem');
    fs.writeFileSync(tempCaPath, '-----BEGIN CERTIFICATE-----\nFAKE\n-----END CERTIFICATE-----');

    try {
      withEnv({ SQL_SSL_CA: tempCaPath, NODE_ENV: 'development' }, () => {
        const config = buildSslConfig('localhost');
        assert.ok(typeof config === 'object' && config !== null);
        assert.ok('ca' in config && Buffer.isBuffer(config.ca));
        assert.equal(config.rejectUnauthorized, true);
      });
    } finally {
      if (fs.existsSync(tempCaPath)) {
        fs.unlinkSync(tempCaPath);
      }
    }
  });

  it('throws clear error when SQL_SSL_CA points to nonexistent file', () => {
    withEnv({ SQL_SSL_CA: '/tmp/nonexistent-ca-file-12345.pem' }, () => {
      assert.throws(() => buildSslConfig('34.93.10.20'), /Unable to read SSL CA certificate/);
    });
  });

  it('strictly rejects incomplete client certificate/key combinations', () => {
    withEnv({ SQL_SSL_CERT: '/path/to/cert.pem', SQL_SSL_KEY: undefined }, () => {
      assert.throws(
        () => buildSslConfig('34.93.10.20'),
        /Incomplete client certificate configuration: SQL_SSL_CERT and SQL_SSL_KEY must both be provided/
      );
    });

    withEnv({ SQL_SSL_CERT: undefined, SQL_SSL_KEY: '/path/to/key.pem' }, () => {
      assert.throws(
        () => buildSslConfig('34.93.10.20'),
        /Incomplete client certificate configuration: SQL_SSL_CERT and SQL_SSL_KEY must both be provided/
      );
    });
  });

  it('loads client certificate and key when both are provided and valid', () => {
    const tempCertPath = path.resolve(__dirname, 'test-dummy-cert.pem');
    const tempKeyPath = path.resolve(__dirname, 'test-dummy-key.pem');
    fs.writeFileSync(tempCertPath, '-----BEGIN CERTIFICATE-----\nCERT\n-----END CERTIFICATE-----');
    fs.writeFileSync(tempKeyPath, '-----BEGIN PRIVATE KEY-----\nKEY\n-----END PRIVATE KEY-----');

    try {
      withEnv(
        {
          SQL_SSL_CERT: tempCertPath,
          SQL_SSL_KEY: tempKeyPath,
          NODE_ENV: 'development',
        },
        () => {
          const config = buildSslConfig('localhost');
          assert.ok(typeof config === 'object' && config !== null);
          assert.ok('cert' in config && Buffer.isBuffer(config.cert));
          assert.ok('key' in config && Buffer.isBuffer(config.key));
        }
      );
    } finally {
      if (fs.existsSync(tempCertPath)) fs.unlinkSync(tempCertPath);
      if (fs.existsSync(tempKeyPath)) fs.unlinkSync(tempKeyPath);
    }
  });

  it('allows SQL_SSL_REJECT_UNAUTHORIZED=false in non-production', () => {
    withEnv(
      {
        SQL_SSL_REJECT_UNAUTHORIZED: 'false',
        SQL_SSL: 'true',
        NODE_ENV: 'development',
      },
      () => {
        const config = buildSslConfig('localhost');
        assert.deepEqual(config, { rejectUnauthorized: false });
      }
    );
  });

  it('strictly rejects SQL_SSL_REJECT_UNAUTHORIZED=false in production', () => {
    withEnv(
      {
        SQL_SSL_REJECT_UNAUTHORIZED: 'false',
        SQL_SSL: 'true',
        NODE_ENV: 'production',
      },
      () => {
        assert.throws(
          () => buildSslConfig('34.93.10.20'),
          /SQL_SSL_REJECT_UNAUTHORIZED cannot be set to "false" in production/
        );
      }
    );
  });
});

describe('buildPoolConfig', () => {
  it('builds a connection string pool config and enforces TLS for remote host in production', () => {
    withEnv({ NODE_ENV: 'production' }, () => {
      const config = buildPoolConfig({
        connectionString: 'postgresql://inventix:secret@34.93.10.20:5432/inventix',
        max: 10,
      });
      assert.equal(config.connectionString, 'postgresql://inventix:secret@34.93.10.20:5432/inventix');
      assert.equal(config.max, 10);
      assert.equal(config.ssl, true);
    });
  });

  it('strictly rejects remote connection string with sslmode=disable in production', () => {
    withEnv({ NODE_ENV: 'production' }, () => {
      assert.throws(
        () =>
          buildPoolConfig({
            connectionString: 'postgresql://inventix:secret@34.93.10.20:5432/inventix?sslmode=disable',
            max: 10,
          }),
        /In production, connection strings cannot disable SSL \(sslmode=disable\) for remote databases/
      );
    });
  });

  it('permits connection string without SSL for localhost and 127.0.0.1 in development and production', () => {
    withEnv({ NODE_ENV: 'development', SQL_SSL: undefined }, () => {
      const config1 = buildPoolConfig({
        connectionString: 'postgresql://inventix:secret@localhost:5432/inventix',
        max: 10,
      });
      assert.equal(config1.ssl, false);

      const config2 = buildPoolConfig({
        connectionString: 'postgresql://inventix:secret@127.0.0.1:5432/inventix',
        max: 10,
      });
      assert.equal(config2.ssl, false);
    });
  });

  it('permits connection string without SSL for unix domain sockets (Cloud SQL Auth Proxy)', () => {
    withEnv({ NODE_ENV: 'development', SQL_SSL: undefined }, () => {
      const config = buildPoolConfig({
        connectionString: 'postgresql://inventix:secret@localhost/inventix?host=/cloudsql/project:region:db',
        max: 5,
      });
      assert.equal(config.ssl, false);
    });
  });

  it('builds a host-based pool config for remote Cloud SQL with SSL', () => {
    withEnv({ NODE_ENV: 'development', SQL_SSL: undefined }, () => {
      const config = buildPoolConfig({
        host: '34.93.10.20',
        database: 'inventix',
        user: 'inventix_user',
        password: 'password123',
        max: 8,
      });
      assert.equal(config.host, '34.93.10.20');
      assert.equal(config.database, 'inventix');
      assert.equal(config.user, 'inventix_user');
      assert.equal(config.password, 'password123');
      assert.equal(config.max, 8);
      assert.equal(config.ssl, true);
    });
  });

  it('builds a host-based pool config for local dev without SSL', () => {
    withEnv({ NODE_ENV: 'development', SQL_SSL: undefined }, () => {
      const config = buildPoolConfig({
        host: '127.0.0.1',
        database: 'inventix',
        user: 'inventix',
        password: 'secretpassword',
        max: 5,
      });
      assert.equal(config.host, '127.0.0.1');
      assert.equal(config.ssl, false);
      assert.equal(config.max, 5);
    });
  });
});

describe('resolveCloudSqlRuntimeConfig', () => {
  it('returns undefined when no Cloud SQL vars are set', () => {
    withEnv(
      {
        SQL_HOST: undefined,
        SQL_DB_NAME: undefined,
        SQL_USER: undefined,
        SQL_PASSWORD: undefined,
      },
      () => {
        assert.equal(resolveCloudSqlRuntimeConfig(), undefined);
      }
    );
  });

  it('throws descriptive error when only some Cloud SQL vars are set', () => {
    withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: undefined,
        SQL_PASSWORD: undefined,
      },
      () => {
        assert.throws(
          () => resolveCloudSqlRuntimeConfig(),
          /Incomplete Cloud SQL configuration: SQL_HOST, SQL_DB_NAME, SQL_USER, and SQL_PASSWORD are all required/
        );
      }
    );
  });

  it('returns config object when all four variables are set', () => {
    withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix_db',
        SQL_USER: 'inventix_user',
        SQL_PASSWORD: 'secretpassword',
      },
      () => {
        const config = resolveCloudSqlRuntimeConfig();
        assert.deepEqual(config, {
          host: '127.0.0.1',
          database: 'inventix_db',
          user: 'inventix_user',
          password: 'secretpassword',
        });
      }
    );
  });
});

describe('admin pool lifecycle and advisory locking', () => {
  it('throws if Cloud SQL runtime is configured but admin credentials are missing', () => {
    withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_password',
        SQL_ADMIN_USER: undefined,
        SQL_ADMIN_PASSWORD: undefined,
        DATABASE_URL: undefined,
      },
      () => {
        assert.throws(
          () => ensureAdminPool(),
          /Cloud SQL schema migrations require SQL_ADMIN_USER and SQL_ADMIN_PASSWORD/
        );
      }
    );
  });

  it('enforces runtime and admin credential separation in production for Cloud SQL', () => {
    withEnv(
      {
        NODE_ENV: 'production',
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: 'same_user',
        SQL_PASSWORD: 'app_password',
        SQL_ADMIN_USER: 'same_user',
        SQL_ADMIN_PASSWORD: 'admin_password',
        DATABASE_URL: undefined,
      },
      () => {
        assert.throws(
          () => ensureAdminPool(),
          /In production, SQL_ADMIN_USER must be separate from the runtime SQL_USER account/
        );
      }
    );
  });

  it('enforces separate ADMIN_DATABASE_URL in production when using DATABASE_URL', () => {
    withEnv(
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://runtime_user:pass@localhost:5432/inventix',
        ADMIN_DATABASE_URL: undefined,
      },
      () => {
        assert.throws(
          () => ensureAdminPool(),
          /In production, migrations require separate admin credentials via ADMIN_DATABASE_URL/
        );
      }
    );

    withEnv(
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://same_user:pass@localhost:5432/inventix',
        ADMIN_DATABASE_URL: 'postgresql://same_user:pass@localhost:5432/inventix',
      },
      () => {
        assert.throws(
          () => ensureAdminPool(),
          /In production, ADMIN_DATABASE_URL must be separate from the runtime DATABASE_URL/
        );
      }
    );
  });

  it('reuses the shared admin pool instance across repeated calls', () => {
    withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_password',
        SQL_ADMIN_USER: 'admin_user',
        SQL_ADMIN_PASSWORD: 'admin_password',
      },
      () => {
        const first = ensureAdminPool();
        const second = ensureAdminPool();
        assert.equal(first.pool, second.pool);
        assert.equal(first.db, second.db);
      }
    );
  });

  it('createAdminPostgresClient reference counting keeps shared pool safe until all clients close', async () => {
    await withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_password',
        SQL_ADMIN_USER: 'admin_user',
        SQL_ADMIN_PASSWORD: 'admin_password',
      },
      async () => {
        const client1 = createAdminPostgresClient();
        const client2 = createAdminPostgresClient();
        assert.equal(client1.pool, client2.pool);

        // Closing client1 should not close the shared pool while client2 is active
        await client1.close();
        const client3 = createAdminPostgresClient();
        assert.equal(client2.pool, client3.pool);

        // Closing remaining clients terminates the pool
        await client2.close();
        await client3.close();

        // Next call creates a fresh pool
        const client4 = createAdminPostgresClient();
        assert.notEqual(client1.pool, client4.pool);
        await client4.close();
      }
    );
  });

  it('closes admin pool cleanly on closeAdminPostgresPools() and closePostgresPool()', async () => {
    await withEnv(
      {
        SQL_HOST: '127.0.0.1',
        SQL_DB_NAME: 'inventix',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_password',
        SQL_ADMIN_USER: 'admin_user',
        SQL_ADMIN_PASSWORD: 'admin_password',
      },
      async () => {
        const first = ensureAdminPool();
        assert.ok(first.pool);
        await closeAdminPostgresPools();
        const second = ensureAdminPool();
        assert.notEqual(first.pool, second.pool);
        await closePostgresPool();
      }
    );
  });

  it('withAdminAdvisoryLock acquires lock, passes session DB, unlocks, and releases client', async () => {
    const executedQueries: string[] = [];
    let clientReleased = false;

    const mockClient = {
      query: async (queryText: string, _params?: unknown[]) => {
        executedQueries.push(queryText);
        return { rows: [] };
      },
      release: () => {
        clientReleased = true;
      },
    };

    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const { pool } = ensureAdminPool();
        const originalConnect = pool.connect.bind(pool);
        (pool as unknown as { connect: () => Promise<unknown> }).connect = async () => mockClient;

        try {
          const result = await withAdminAdvisoryLock(99999, async (_sessionDb, client) => {
            assert.equal(client as unknown, mockClient);
            return 'work completed';
          });

          assert.equal(result, 'work completed');
          assert.equal(clientReleased, true);
          assert.ok(executedQueries.includes('SELECT pg_advisory_lock($1)'));
          assert.ok(executedQueries.includes('SELECT pg_advisory_unlock($1)'));
        } finally {
          pool.connect = originalConnect;
        }
      }
    );
  });

  it('repeated close calls on an admin client are idempotent', async () => {
    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const client = createAdminPostgresClient();
        await client.close();
        // Subsequent close calls must succeed without error
        await client.close();
        await client.close();
      }
    );
  });

  it('closing a client while withAdminAdvisoryLock is active does not end the pool', async () => {
    const executedQueries: string[] = [];
    let clientReleased = false;

    const mockClient = {
      query: async (queryText: string, _params?: unknown[]) => {
        executedQueries.push(queryText);
        return { rows: [] };
      },
      release: () => {
        clientReleased = true;
      },
    };

    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const adminClient = createAdminPostgresClient();
        const { pool } = ensureAdminPool();
        const originalConnect = pool.connect.bind(pool);
        (pool as unknown as { connect: () => Promise<unknown> }).connect = async () => mockClient;

        try {
          const result = await withAdminAdvisoryLock(77777, async () => {
            // While advisory lock is active, close the admin client
            await adminClient.close();
            // Pool must remain open because advisory lock holds an active lease
            assert.equal(pool.ending, false);
            return 'lock-work-finished';
          });

          assert.equal(result, 'lock-work-finished');
          assert.equal(clientReleased, true);
        } finally {
          pool.connect = originalConnect;
        }
      }
    );
  });

  it('closeAdminPostgresPools drains active operations before ending the pool', async () => {
    let operationFinished = false;
    let poolEnded = false;

    const mockClient = {
      query: async () => ({ rows: [] }),
      release: () => undefined,
    };

    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const { pool } = ensureAdminPool();
        const originalConnect = pool.connect.bind(pool);
        const originalEnd = pool.end.bind(pool);
        (pool as unknown as { connect: () => Promise<unknown> }).connect = async () => mockClient;
        (pool as unknown as { end: () => Promise<void> }).end = async () => {
          poolEnded = true;
          await originalEnd();
        };

        let releaseCallback: () => void;
        const callbackBlocker = new Promise<void>((resolve) => {
          releaseCallback = resolve;
        });

        try {
          const lockPromise = withAdminAdvisoryLock(88888, async () => {
            await callbackBlocker;
            operationFinished = true;
            return 'drained-work';
          });

          // While lock callback is in-flight, request pool shutdown
          const closePromise = closeAdminPostgresPools();

          // Shutdown must wait and not end pool before the operation finishes
          await new Promise((r) => setTimeout(r, 20));
          assert.equal(operationFinished, false);
          assert.equal(poolEnded, false);

          // Allow callback to complete
          releaseCallback!();

          const result = await lockPromise;
          assert.equal(result, 'drained-work');

          await closePromise;
          assert.equal(operationFinished, true);
          assert.equal(poolEnded, true);
        } finally {
          pool.connect = originalConnect;
          pool.end = originalEnd;
        }
      }
    );
  });

  it('withAdminAdvisoryLock releases lease when pool.connect fails', async () => {
    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const { pool } = ensureAdminPool();
        const originalConnect = pool.connect.bind(pool);
        (pool as unknown as { connect: () => Promise<unknown> }).connect = async () => {
          throw new Error('Connection acquisition failed');
        };

        try {
          await assert.rejects(
            async () => {
              await withAdminAdvisoryLock(12345, async () => 'never reached');
            },
            /Connection acquisition failed/
          );

          // Lease must be released, so shutdown drains immediately without hanging
          await closeAdminPostgresPools();
        } finally {
          pool.connect = originalConnect;
        }
      }
    );
  });

  it('withAdminAdvisoryLock releases client and lease when advisory lock query fails', async () => {
    let clientReleased = false;
    const mockClient = {
      query: async (queryText: string) => {
        if (queryText.includes('pg_advisory_lock')) {
          throw new Error('Advisory lock acquisition failed');
        }
        return { rows: [] };
      },
      release: () => {
        clientReleased = true;
      },
    };

    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const { pool } = ensureAdminPool();
        const originalConnect = pool.connect.bind(pool);
        (pool as unknown as { connect: () => Promise<unknown> }).connect = async () => mockClient;

        try {
          await assert.rejects(
            async () => {
              await withAdminAdvisoryLock(12345, async () => 'never reached');
            },
            /Advisory lock acquisition failed/
          );

          assert.equal(clientReleased, true);
          // Lease was released in finally, pool can drain and close cleanly
          await closeAdminPostgresPools();
        } finally {
          pool.connect = originalConnect;
        }
      }
    );
  });

  it('stale client handle from old pool does not affect newly created pool', async () => {
    await withEnv(
      {
        DATABASE_URL: 'postgresql://admin:secret@localhost:5432/inventix_test',
      },
      async () => {
        const client1 = createAdminPostgresClient();
        const pool1 = client1.pool;

        // Close client1 so pool1 can be shut down
        await client1.close();
        await closeAdminPostgresPools();

        // Create client2 on a fresh pool
        const client2 = createAdminPostgresClient();
        const pool2 = client2.pool;
        assert.notEqual(pool1, pool2);

        // Stale duplicate close on client1 must not decrement or affect pool2
        await client1.close();
        assert.equal(pool2.ending, false);

        await client2.close();
      }
    );
  });
});

describe('missing configuration handling', () => {
  it('throws descriptive error when pgPool or db are accessed without PostgreSQL credentials', () => {
    withEnv(
      {
        SQL_HOST: undefined,
        SQL_DB_NAME: undefined,
        SQL_USER: undefined,
        SQL_PASSWORD: undefined,
        DATABASE_URL: undefined,
      },
      () => {
        assert.ok(pgPool);
        assert.ok(db);
        assert.throws(
          () => pgPool.query('SELECT 1'),
          /PostgreSQL configuration is required|PostgreSQL database initialization requires/
        );
      }
    );
  });

  it('checkPostgresHealth returns false gracefully when database is unreachable', async () => {
    withEnv(
      {
        SQL_HOST: undefined,
        SQL_DB_NAME: undefined,
        SQL_USER: undefined,
        SQL_PASSWORD: undefined,
        DATABASE_URL: undefined,
      },
      async () => {
        const isHealthy = await checkPostgresHealth();
        assert.equal(isHealthy, false);
      }
    );
  });
});
