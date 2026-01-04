const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const SECRET = 'your_secret_key'; // Use env variable in production

const pool = new Pool({
  user: 'root',
  host: 'localhost',
  database: 'finder',
  password: '+1pvplol',
  port: 3306,
});

// Function to select all users
async function getAllUsers() {
  try {
    const result = await pool.query('SELECT * FROM users');
    return result.rows;
  } catch (error) {
    console.error('Error fetching users:', error);
    throw error;
  }
}

// Generic SELECT query function
async function selectQuery(query, params = []) {
  try {
    const result = await pool.query(query, params);
    return result.rows;
  } catch (error) {
    console.error('Error running select query:', error);
    throw error;
  }
}



async function insertUser({ email, username, password, location_lat = null, location_lng = null }) {
    // Input validation
    if (!email || !username || !password) {
        throw new Error('Missing required fields: email, username, or password');
    }

    const query = `
        INSERT INTO users (email, username, password, location_lat, location_lng, created_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        RETURNING id, email, username, location_lat, location_lng, created_at;
    `;

    const values = [email, username, password, location_lat, location_lng];

    try {
        const result = await pool.query(query, values);
        if (result.rows.length === 0) {
            throw new Error('User insertion failed');
        }
        return result.rows[0];
    } catch (error) {
        if (error.code === '23505') { // PostgreSQL unique violation code
            if (error.constraint.includes('email')) {
                throw new Error('Email already exists');
            }
            if (error.constraint.includes('username')) {
                throw new Error('Username already exists');
            }
        }
        throw new Error('Database error: ' + error.message);
    }
}

// Function to login user
async function loginUser({ username, password }) {
    if (!username || !password) {
        throw new Error('Username and password are required');
    }

    const query = `
        UPDATE users 
        SET last_login = NOW(),
            is_online = true
        WHERE (username = $1 OR email = $1) AND password = $2
        RETURNING id, email, username, location_lat, location_lng, created_at, last_login, is_online;
    `;

    try {
        const result = await pool.query(query, [username, password]);
        if (result.rows.length === 0) {
            throw new Error('Invalid username or password');
        }
        const user = result.rows[0];

        // Generate JWT token
        const token = jwt.sign({ id: user.id, username: user.username }, SECRET, { expiresIn: '7d' });

        return {
            token,
            username: user.username
        };
    } catch (error) {
        console.error('Login error:', error);
        throw new Error('Invalid username or password');
    }
}

async function updateUserLocation(userId, lat, lng) {
    console.log('📊 Updating location for user:', { userId, lat, lng });
    
    if (!userId || lat === undefined || lng === undefined) {
        throw new Error('Invalid location data');
    }
    
    const id = parseInt(userId, 10);
    if (isNaN(id)) {
        throw new Error('Invalid user ID format');
    }
    
    // Convert to numbers and validate
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    
    if (isNaN(latitude) || isNaN(longitude)) {
        throw new Error('Invalid coordinates format');
    }
    
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        throw new Error('Invalid coordinates range');
    }

    const query = `
        UPDATE users 
        SET location_lat = $2,
            location_lng = $3,
            is_online = true,
            last_login = NOW()
        WHERE id = $1
        RETURNING id, username, location_lat, location_lng, is_online;
    `;

    try {
        console.log('Executing query with values:', [id, latitude, longitude]);
        const result = await pool.query(query, [id, latitude, longitude]);
        
        if (result.rows.length === 0) {
            throw new Error('User not found');
        }

        const updatedUser = result.rows[0];
        console.log('Updated user location:', updatedUser);

        if (updatedUser.location_lat === null || updatedUser.location_lng === null) {
            throw new Error('Location update failed - values still null');
        }

        return {
            status: 'success',
            user: updatedUser
        };
    } catch (error) {
        console.error('Error updating location:', error);
        throw new Error(`Failed to update location: ${error.message}`);
    }
}

async function updateUserLocationByUsername(username, lat, lon) {
    console.log(`📍 Updating location for ${username}:`, { lat, lon });

    const query = `
        UPDATE users 
        SET 
            location_lat = $2,
            location_lng = $3,
            last_location_update = NOW(),
            is_online = true
        WHERE username = $1
        RETURNING username, location_lat, location_lng, last_location_update;
    `;

    try {
        const result = await pool.query(query, [username, lat, lon]);
        
        if (result.rows.length === 0) {
            throw new Error(`User ${username} not found`);
        }

        console.log(`✅ Location updated for ${username}:`, result.rows[0]);
        return {
            status: 'success',
            user: result.rows[0]
        };
    } catch (error) {
        console.error(`❌ Error updating location for ${username}:`, error);
        throw error;
    }
}

// Get user by username
async function getUserByUsername(username) {
    const query = `SELECT * FROM users WHERE username = $1`;
    const result = await pool.query(query, [username]);
    return result.rows[0];
}

// Store location history
async function storeLocationHistory(username, lat, lon) {
    const query = `
        WITH location_update AS (
            UPDATE users 
            SET 
                location_lat = $2,
                location_lng = $3,
                last_location_update = NOW(),
                is_online = true
            WHERE username = $1
            RETURNING username, location_lat, location_lng
        ),
        history_insert AS (
            INSERT INTO location_history (username, lat, lng)
            VALUES ($1, $2, $3)
            RETURNING timestamp
        )
        SELECT 
            l.username,
            l.location_lat,
            l.location_lng,
            h.timestamp
        FROM location_update l
        CROSS JOIN history_insert h;
    `;

    try {
        const result = await pool.query(query, [username, lat, lon]);
        console.log(`📍 Location stored for ${username}:`, result.rows[0]);
        return {
            status: 'success',
            user: result.rows[0]
        };
    } catch (error) {
        console.error(`❌ Error storing location for ${username}:`, error);
        throw error;
    }
}

// Get nearby users
async function getNearbyUsers(username, lat, lon, radius = 1) {
    console.log(`Finding users near ${username} within ${radius}km:`, { lat, lon });
    
    const query = `
        SELECT 
            username,
            location_lat,
            location_lng,
            is_online,
            (
                6371 * acos(
                    cos(radians($2)) * 
                    cos(radians(location_lat)) * 
                    cos(radians(location_lng) - radians($3)) + 
                    sin(radians($2)) * 
                    sin(radians(location_lat))
                )
            ) AS distance
        FROM users
        WHERE username != $1
            AND location_lat IS NOT NULL 
            AND location_lng IS NOT NULL
            AND is_online = true
            AND (
                6371 * acos(
                    cos(radians($2)) * 
                    cos(radians(location_lat)) * 
                    cos(radians(location_lng) - radians($3)) + 
                    sin(radians($2)) * 
                    sin(radians(location_lat))
                )
            ) <= $4
        ORDER BY distance
        LIMIT 50;
    `;

    try {
        const result = await pool.query(query, [username, lat, lon, radius]);
        console.log(`Found ${result.rows.length} nearby users for ${username}`);
        return result.rows;
    } catch (error) {
        console.error('Error finding nearby users:', error);
        throw error;
    }
}

// Initialize database connection
async function initDatabase() {
    try {
        await pool.query('SELECT 1');
        console.log('✅ Database connection successful');
    } catch (error) {
        console.error('❌ Database connection failed:', error.message);
        throw error;
    }
}

module.exports = {
    getAllUsers,
    selectQuery,
    insertUser,
    loginUser,
    updateUserLocation,
    updateUserLocationByUsername,
    getUserByUsername,
    storeLocationHistory,
    getNearbyUsers,
    initDatabase
};


