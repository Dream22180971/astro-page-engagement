/**
 * Minimal D1-compatible adapter over Node's built-in SQLite, used by the demo
 * and tests. Requires Node >= 22.5 (`node:sqlite`).
 */
import { DatabaseSync } from 'node:sqlite';

export function createSqliteD1(schemaSql = '') {
  const db = new DatabaseSync(':memory:');
  if (schemaSql) db.exec(schemaSql);

  return {
    sqlite: db,
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...args) {
          params = args;
          statement._params = args;
          return statement;
        },
        async first() {
          return db.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: db.prepare(sql).all(...params) };
        },
        async run() {
          const info = db.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(info.changes) } };
        },
        _sql: sql,
        _params: [],
      };
      return statement;
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        for (const statement of statements) {
          db.prepare(statement._sql).run(...statement._params);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return statements.map(() => ({ success: true }));
    },
  };
}
