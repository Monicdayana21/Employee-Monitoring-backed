import { Router } from 'express';
import bcrypt from 'bcryptjs';
import pool from '../db.js';
import { authenticateToken, adminOnly } from '../middleware/auth.js';

const router = Router();

// All admin routes require authentication + admin role
router.use(authenticateToken, adminOnly);

// ============ GET ALL EMPLOYEES ============
router.get('/employees', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, email, department, designation, phone, status, created_at 
       FROM employees 
       WHERE role = 'employee' 
       ORDER BY created_at DESC`
    );

    // Get task stats for each employee
    const employees = await Promise.all(
      result.rows.map(async (emp) => {
        const taskStats = await pool.query(
          `SELECT 
            COUNT(*) FILTER (WHERE status = 'pending') as pending_tasks,
            COUNT(*) FILTER (WHERE status = 'in_progress') as in_progress_tasks,
            COUNT(*) FILTER (WHERE status = 'completed') as completed_tasks,
            COUNT(*) as total_tasks
          FROM tasks WHERE assigned_to = $1`,
          [emp.id]
        );
        return { ...emp, ...taskStats.rows[0] };
      })
    );

    res.json({ success: true, employees });
  } catch (err) {
    console.error('Get employees error:', err);
    res.status(500).json({ error: 'Failed to fetch employees' });
  }
});

// ============ CREATE EMPLOYEE ============
router.post('/employees', async (req, res) => {
  const { name, email, password, department, designation, phone } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }

  try {
    // Check if email already exists
    const existing = await pool.query('SELECT id FROM employees WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Email already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const result = await pool.query(
      `INSERT INTO employees (name, email, password_hash, role, department, designation, phone)
       VALUES ($1, $2, $3, 'employee', $4, $5, $6)
       RETURNING id, name, email, department, designation, phone, status, created_at`,
      [name, email, password_hash, department || null, designation || null, phone || null]
    );

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [result.rows[0].id, name, 'account_created', `Employee account created for ${email}`]
    );

    res.status(201).json({ success: true, employee: result.rows[0] });
  } catch (err) {
    console.error('Create employee error:', err);
    res.status(500).json({ error: 'Failed to create employee' });
  }
});

// ============ UPDATE EMPLOYEE ============
router.put('/employees/:id', async (req, res) => {
  const { id } = req.params;
  const { name, email, department, designation, phone, status } = req.body;

  try {
    const result = await pool.query(
      `UPDATE employees 
       SET name = COALESCE($1, name), 
           email = COALESCE($2, email),
           department = COALESCE($3, department),
           designation = COALESCE($4, designation),
           phone = COALESCE($5, phone),
           status = COALESCE($6, status),
           updated_at = NOW()
       WHERE id = $7 AND role = 'employee'
       RETURNING id, name, email, department, designation, phone, status`,
      [name, email, department, designation, phone, status, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    res.json({ success: true, employee: result.rows[0] });
  } catch (err) {
    console.error('Update employee error:', err);
    res.status(500).json({ error: 'Failed to update employee' });
  }
});

// ============ DELETE EMPLOYEE ============
router.delete('/employees/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const result = await pool.query(
      'DELETE FROM employees WHERE id = $1 AND role = $2 RETURNING name',
      [id, 'employee']
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Employee not found' });
    }

    res.json({ success: true, message: `Employee ${result.rows[0].name} deleted` });
  } catch (err) {
    console.error('Delete employee error:', err);
    res.status(500).json({ error: 'Failed to delete employee' });
  }
});

// ============ ALLOCATE TASK TO EMPLOYEE ============
router.post('/tasks', async (req, res) => {
  const { title, description, assigned_to, priority, category, due_date } = req.body;

  if (!title || !assigned_to) {
    return res.status(400).json({ error: 'Title and assigned employee are required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO tasks (title, description, assigned_to, assigned_by, priority, category, due_date, is_self_assigned)
       VALUES ($1, $2, $3, 'admin', $4, $5, $6, false)
       RETURNING *`,
      [title, description || null, assigned_to, priority || 'medium', category || null, due_date || null]
    );

    // Get employee name for activity log
    const emp = await pool.query('SELECT name FROM employees WHERE id = $1', [assigned_to]);
    const empName = emp.rows[0]?.name || 'Unknown';

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [assigned_to, empName, 'task_assigned', `Task "${title}" assigned by admin`]
    );

    res.status(201).json({ success: true, task: result.rows[0] });
  } catch (err) {
    console.error('Create task error:', err);
    res.status(500).json({ error: 'Failed to create task' });
  }
});

// ============ GET ALL TASKS (Admin view) ============
router.get('/tasks', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT t.*, e.name as employee_name, e.department as employee_department
       FROM tasks t
       LEFT JOIN employees e ON t.assigned_to = e.id
       ORDER BY t.created_at DESC`
    );
    res.json({ success: true, tasks: result.rows });
  } catch (err) {
    console.error('Get tasks error:', err);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

// ============ DELETE TASK ============
router.delete('/tasks/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query('DELETE FROM tasks WHERE id = $1', [id]);
    res.json({ success: true, message: 'Task deleted' });
  } catch (err) {
    console.error('Delete task error:', err);
    res.status(500).json({ error: 'Failed to delete task' });
  }
});

// ============ DASHBOARD ANALYTICS ============
router.get('/analytics', async (req, res) => {
  try {
    // Total employees
    const totalEmp = await pool.query(
      "SELECT COUNT(*) as count FROM employees WHERE role = 'employee'"
    );

    // Active employees
    const activeEmp = await pool.query(
      "SELECT COUNT(*) as count FROM employees WHERE role = 'employee' AND status = 'active'"
    );

    // Task stats
    const taskStats = await pool.query(`
      SELECT 
        COUNT(*) as total_tasks,
        COUNT(*) FILTER (WHERE status = 'pending') as pending_tasks,
        COUNT(*) FILTER (WHERE status = 'in_progress') as in_progress_tasks,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_tasks
      FROM tasks
    `);

    // Today's tasks
    const todayTasks = await pool.query(`
      SELECT COUNT(*) as count FROM tasks 
      WHERE DATE(created_at) = CURRENT_DATE
    `);

    // Today's completed
    const todayCompleted = await pool.query(`
      SELECT COUNT(*) as count FROM tasks 
      WHERE DATE(completed_at) = CURRENT_DATE AND status = 'completed'
    `);

    // Today's checkins
    const todayCheckins = await pool.query(`
      SELECT COUNT(*) as count FROM check_ins 
      WHERE date = CURRENT_DATE
    `);

    // Top performers (most completed tasks)
    const topPerformers = await pool.query(`
      SELECT e.name, e.department, COUNT(t.id) as completed_count
      FROM employees e
      JOIN tasks t ON e.id = t.assigned_to
      WHERE t.status = 'completed'
      GROUP BY e.id, e.name, e.department
      ORDER BY completed_count DESC
      LIMIT 5
    `);

    // Department-wise task distribution
    const deptStats = await pool.query(`
      SELECT e.department, 
        COUNT(t.id) as total,
        COUNT(t.id) FILTER (WHERE t.status = 'completed') as completed
      FROM employees e
      LEFT JOIN tasks t ON e.id = t.assigned_to
      WHERE e.department IS NOT NULL
      GROUP BY e.department
    `);

    res.json({
      success: true,
      analytics: {
        totalEmployees: parseInt(totalEmp.rows[0].count),
        activeEmployees: parseInt(activeEmp.rows[0].count),
        ...taskStats.rows[0],
        todayNewTasks: parseInt(todayTasks.rows[0].count),
        todayCompleted: parseInt(todayCompleted.rows[0].count),
        todayCheckins: parseInt(todayCheckins.rows[0].count),
        topPerformers: topPerformers.rows,
        departmentStats: deptStats.rows
      }
    });
  } catch (err) {
    console.error('Analytics error:', err);
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// ============ TODAY'S ACTIVITY ============
router.get('/activity/today', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM activity_logs 
       WHERE DATE(created_at) = CURRENT_DATE 
       ORDER BY created_at DESC
       LIMIT 50`
    );
    res.json({ success: true, activities: result.rows });
  } catch (err) {
    console.error('Activity error:', err);
    res.status(500).json({ error: 'Failed to fetch activities' });
  }
});

// ============ ALL ACTIVITY LOGS ============
router.get('/activity', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT 100'
    );
    res.json({ success: true, activities: result.rows });
  } catch (err) {
    console.error('Activity error:', err);
    res.status(500).json({ error: 'Failed to fetch activities' });
  }
});

// ============ CHART ANALYTICS (with filters) ============
router.get('/analytics/charts', async (req, res) => {
  const { employee_id, from_date, to_date } = req.query;

  try {
    let dateFilter = '';
    let empFilter = '';
    const params = [];
    let paramIdx = 1;

    if (employee_id) {
      empFilter = ` AND t.assigned_to = $${paramIdx}`;
      params.push(parseInt(employee_id));
      paramIdx++;
    }
    if (from_date) {
      dateFilter += ` AND t.created_at >= $${paramIdx}::timestamp`;
      params.push(from_date);
      paramIdx++;
    }
    if (to_date) {
      dateFilter += ` AND t.created_at <= ($${paramIdx}::date + interval '1 day')`;
      params.push(to_date);
      paramIdx++;
    }

    // Task status distribution (for pie chart)
    const statusDist = await pool.query(
      `SELECT status, COUNT(*)::int as count FROM tasks t WHERE 1=1 ${empFilter} ${dateFilter} GROUP BY status`,
      params
    );

    // Priority distribution (for pie chart)
    const priorityDist = await pool.query(
      `SELECT priority, COUNT(*)::int as count FROM tasks t WHERE 1=1 ${empFilter} ${dateFilter} GROUP BY priority`,
      params
    );

    // Per-employee task counts (for bar chart)
    const empTaskCounts = await pool.query(
      `SELECT e.name, 
        COUNT(t.id)::int as total,
        COUNT(t.id) FILTER (WHERE t.status='completed')::int as completed,
        COUNT(t.id) FILTER (WHERE t.status='pending')::int as pending,
        COUNT(t.id) FILTER (WHERE t.status='in_progress')::int as in_progress
      FROM employees e
      LEFT JOIN tasks t ON e.id = t.assigned_to ${empFilter ? empFilter.replace('t.assigned_to', 'e.id') : ''} ${dateFilter ? 'AND 1=1 ' + dateFilter : ''}
      WHERE e.role='employee'
      GROUP BY e.id, e.name
      ORDER BY total DESC`,
      params
    );

    // Daily task creation trend (for bar chart)
    const dailyParams = [];
    let dailyParamIdx = 1;
    let dailyEmpFilter = '';
    let dailyDateFilter = '';
    if (employee_id) {
      dailyEmpFilter = ` AND t.assigned_to = $${dailyParamIdx}`;
      dailyParams.push(parseInt(employee_id));
      dailyParamIdx++;
    }
    if (from_date) {
      dailyDateFilter += ` AND t.created_at >= $${dailyParamIdx}::timestamp`;
      dailyParams.push(from_date);
      dailyParamIdx++;
    }
    if (to_date) {
      dailyDateFilter += ` AND t.created_at <= ($${dailyParamIdx}::date + interval '1 day')`;
      dailyParams.push(to_date);
      dailyParamIdx++;
    }

    const dailyTrend = await pool.query(
      `SELECT DATE(t.created_at) as date, COUNT(*)::int as tasks_created,
        COUNT(*) FILTER (WHERE t.status='completed')::int as tasks_completed
      FROM tasks t WHERE 1=1 ${dailyEmpFilter} ${dailyDateFilter}
      GROUP BY DATE(t.created_at)
      ORDER BY date DESC LIMIT 30`,
      dailyParams
    );

    // Category distribution (for bar chart)
    const categoryDist = await pool.query(
      `SELECT COALESCE(category, 'Uncategorized') as category, COUNT(*)::int as count
      FROM tasks t WHERE 1=1 ${empFilter} ${dateFilter}
      GROUP BY category ORDER BY count DESC`,
      params
    );

    res.json({
      success: true,
      charts: {
        statusDistribution: statusDist.rows,
        priorityDistribution: priorityDist.rows,
        employeeTaskCounts: empTaskCounts.rows,
        dailyTrend: dailyTrend.rows.reverse(),
        categoryDistribution: categoryDist.rows
      }
    });
  } catch (err) {
    console.error('Chart analytics error:', err);
    res.status(500).json({ error: 'Failed to fetch chart data' });
  }
});

export default router;
