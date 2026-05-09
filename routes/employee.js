import { Router } from 'express';
import pool from '../db.js';
import { authenticateToken, employeeOnly } from '../middleware/auth.js';

const router = Router();

// All employee routes require authentication + employee role
router.use(authenticateToken, employeeOnly);

// ============ GET EMPLOYEE PROFILE ============
router.get('/profile', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, department, designation, phone, status, created_at FROM employees WHERE id = $1',
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    res.json({ success: true, employee: result.rows[0] });
  } catch (err) {
    console.error('Profile error:', err);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

// ============ CHECK IN ============
router.post('/check-in', async (req, res) => {
  try {
    // Check if already checked in today
    const existing = await pool.query(
      'SELECT * FROM check_ins WHERE employee_id = $1 AND date = CURRENT_DATE',
      [req.user.id]
    );

    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Already checked in today', checkIn: existing.rows[0] });
    }

    const result = await pool.query(
      'INSERT INTO check_ins (employee_id, date) VALUES ($1, CURRENT_DATE) RETURNING *',
      [req.user.id]
    );

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [req.user.id, req.user.name, 'check_in', 'Employee checked in for the day']
    );

    res.status(201).json({ success: true, checkIn: result.rows[0] });
  } catch (err) {
    console.error('Check-in error:', err);
    res.status(500).json({ error: 'Failed to check in' });
  }
});

// ============ CHECK OUT ============
router.post('/check-out', async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE check_ins SET check_out_time = NOW(), status = 'checked_out' 
       WHERE employee_id = $1 AND date = CURRENT_DATE AND status = 'checked_in'
       RETURNING *`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'No active check-in found for today' });
    }

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [req.user.id, req.user.name, 'check_out', 'Employee checked out']
    );

    res.json({ success: true, checkIn: result.rows[0] });
  } catch (err) {
    console.error('Check-out error:', err);
    res.status(500).json({ error: 'Failed to check out' });
  }
});

// ============ GET CHECK-IN STATUS ============
router.get('/check-in/status', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM check_ins WHERE employee_id = $1 AND date = CURRENT_DATE',
      [req.user.id]
    );
    res.json({
      success: true,
      checkedIn: result.rows.length > 0,
      checkIn: result.rows[0] || null
    });
  } catch (err) {
    console.error('Check-in status error:', err);
    res.status(500).json({ error: 'Failed to get check-in status' });
  }
});

// ============ GET MY TASKS ============
router.get('/tasks', async (req, res) => {
  try {
    const { status } = req.query;
    let query = 'SELECT * FROM tasks WHERE assigned_to = $1';
    const params = [req.user.id];

    if (status) {
      query += ' AND status = $2';
      params.push(status);
    }

    query += ' ORDER BY CASE priority WHEN \'urgent\' THEN 1 WHEN \'high\' THEN 2 WHEN \'medium\' THEN 3 WHEN \'low\' THEN 4 END, created_at DESC';

    const result = await pool.query(query, params);
    res.json({ success: true, tasks: result.rows });
  } catch (err) {
    console.error('Get tasks error:', err);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

// ============ SELF-ASSIGN TASK ============
router.post('/tasks', async (req, res) => {
  const { title, description, priority, category, due_date } = req.body;

  if (!title) {
    return res.status(400).json({ error: 'Task title is required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO tasks (title, description, assigned_to, assigned_by, priority, category, due_date, is_self_assigned)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       RETURNING *`,
      [title, description || null, req.user.id, req.user.name, priority || 'medium', category || null, due_date || null]
    );

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [req.user.id, req.user.name, 'task_self_assigned', `Self-assigned task: "${title}"`]
    );

    res.status(201).json({ success: true, task: result.rows[0] });
  } catch (err) {
    console.error('Self-assign task error:', err);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

// ============ UPDATE TASK STATUS ============
router.patch('/tasks/:id', async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  const validStatuses = ['pending', 'in_progress', 'completed'];
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  try {
    const updates = { status };
    let query = 'UPDATE tasks SET status = $1, updated_at = NOW()';
    const params = [status];

    if (status === 'in_progress') {
      query += ', started_at = NOW()';
    } else if (status === 'completed') {
      query += ', completed_at = NOW()';
    }

    query += ` WHERE id = $${params.length + 1} AND assigned_to = $${params.length + 2} RETURNING *`;
    params.push(id, req.user.id);

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Task not found or not assigned to you' });
    }

    // Log activity
    const actionMap = {
      'in_progress': 'task_started',
      'completed': 'task_completed',
      'pending': 'task_reset'
    };
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [req.user.id, req.user.name, actionMap[status], `Task "${result.rows[0].title}" marked as ${status}`]
    );

    res.json({ success: true, task: result.rows[0] });
  } catch (err) {
    console.error('Update task error:', err);
    res.status(500).json({ error: 'Failed to update task' });
  }
});

// ============ MY TASK STATS ============
router.get('/tasks/stats', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT 
        COUNT(*) as total_tasks,
        COUNT(*) FILTER (WHERE status = 'pending') as pending_tasks,
        COUNT(*) FILTER (WHERE status = 'in_progress') as in_progress_tasks,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_tasks,
        COUNT(*) FILTER (WHERE is_self_assigned = true) as self_assigned_tasks,
        COUNT(*) FILTER (WHERE DATE(completed_at) = CURRENT_DATE) as completed_today
      FROM tasks WHERE assigned_to = $1`,
      [req.user.id]
    );

    res.json({ success: true, stats: result.rows[0] });
  } catch (err) {
    console.error('Task stats error:', err);
    res.status(500).json({ error: 'Failed to fetch task stats' });
  }
});

export default router;
