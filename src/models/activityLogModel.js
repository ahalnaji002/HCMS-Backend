const db = require("../config/database");

const ACTIVITY_LOG_COLUMNS = [
  "id",
  "user_id",
  "action",
  "entity_type",
  "entity_id",
  "description",
  "ip_address",
  "created_at",
];

async function create(activityLog, connection) {
  const [id] = await connection("activity_logs").insert({
    user_id: activityLog.user_id,
    action: activityLog.action,
    entity_type: activityLog.entity_type,
    entity_id: activityLog.entity_id,
    description: activityLog.description,
    ip_address: activityLog.ip_address,
  });

  return findById(id, connection);
}

function findById(logId, connection = db) {
  return connection("activity_logs")
    .select(ACTIVITY_LOG_COLUMNS)
    .where({ id: logId })
    .first();
}

function applyFilters(query, filters) {
  if (filters.user_id !== undefined) {
    query.where("activity_logs.user_id", filters.user_id);
  }
  if (filters.action !== undefined) {
    query.where("activity_logs.action", filters.action);
  }
  if (filters.entity_type !== undefined) {
    query.where("activity_logs.entity_type", filters.entity_type);
  }
  if (filters.entity_id !== undefined) {
    query.where("activity_logs.entity_id", filters.entity_id);
  }
  if (filters.date_from !== undefined) {
    query.where("activity_logs.created_at", ">=", filters.date_from);
  }
  if (filters.date_to !== undefined) {
    query.where("activity_logs.created_at", "<=", filters.date_to);
  }

  return query;
}

// List view: log columns plus the actor's name and role, so the admin screen
// can say who did it. Anonymous events (failed sign-in for an unknown email)
// keep both NULL.
function listViewQuery(connection) {
  return connection("activity_logs")
    .leftJoin("users as actors", "actors.id", "activity_logs.user_id")
    .select(
      ...ACTIVITY_LOG_COLUMNS.map((column) => `activity_logs.${column}`),
      "actors.full_name as user_name",
      "actors.role as user_role",
    );
}

async function listPaginated(filters, page, limit, connection = db) {
  const itemsQuery = applyFilters(listViewQuery(connection), filters);
  const countQuery = applyFilters(
    connection("activity_logs").count({ total: "activity_logs.id" }),
    filters,
  );

  const [items, countRow] = await Promise.all([
    itemsQuery
      .orderBy("activity_logs.created_at", "desc")
      .orderBy("activity_logs.id", "desc")
      .limit(limit)
      .offset((page - 1) * limit),
    countQuery.first(),
  ]);

  return {
    items,
    total: Number(countRow.total),
  };
}

module.exports = {
  ACTIVITY_LOG_COLUMNS,
  create,
  findById,
  listPaginated,
};
