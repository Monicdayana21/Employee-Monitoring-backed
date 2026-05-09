import { Router } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import pool from '../db.js';
import dotenv from 'dotenv';

dotenv.config();
const router = Router();

// ============ ADMIN LOGIN (Static credentials) ============
router.post('/admin/login', (req, res) => {
  const { email, password } = req.body;

  if (email === process.env.ADMIN_EMAIL && password === process.env.ADMIN_PASSWORD) {
    const token = jwt.sign(
      { id: 0, email, role: 'admin', name: 'Admin' },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );
    return res.json({
      success: true,
      token,
      user: { id: 0, email, role: 'admin', name: 'Admin' }
    });
  }

  return res.status(401).json({ error: 'Invalid admin credentials' });
});

// ============ EMPLOYEE LOGIN ============
router.post('/employee/login', async (req, res) => {
  const { email, password } = req.body;

  try {
    const result = await pool.query(
      'SELECT * FROM employees WHERE email = $1 AND status = $2',
      [email, 'active']
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials or account inactive' });
    }

    const employee = result.rows[0];
    const validPassword = await bcrypt.compare(password, employee.password_hash);

    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      {
        id: employee.id,
        email: employee.email,
        role: 'employee',
        name: employee.name
      },
      process.env.JWT_SECRET,
      { expiresIn: '12h' }
    );

    // Log activity
    await pool.query(
      'INSERT INTO activity_logs (employee_id, employee_name, action, details) VALUES ($1, $2, $3, $4)',
      [employee.id, employee.name, 'login', 'Employee logged in']
    );

    return res.json({
      success: true,
      token,
      user: {
        id: employee.id,
        email: employee.email,
        role: 'employee',
        name: employee.name,
        department: employee.department,
        designation: employee.designation
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Server error during login' });
  }
});

export default router;
