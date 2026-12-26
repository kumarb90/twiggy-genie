let storage, schema;
export function setStorage(value) {
  storage=value;
  if(schema) storage.sql.exec(schema);
}
export const db={
  exec(sql) { schema=sql; if(storage) storage.sql.exec(sql); },
  prepare(sql) {
    const execute=(...args)=>storage.sql.exec(sql,...args);
    return {
      get:(...args)=>execute(...args).toArray()[0],
      all:(...args)=>execute(...args).toArray(),
      run:(...args)=>{const cursor=execute(...args); return {changes:cursor.rowsWritten};}
    };
  },
  transaction(fn) { return storage.transactionSync(fn); }
};
