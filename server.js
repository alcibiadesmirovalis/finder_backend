const express = require('express');
const cors = require('cors');
const { createServer } = require('http');
const { Server } = require('socket.io');
const { 
  pool, 
  initDatabase, 
  insertUser, 
  getAllUsers, 
  loginUser, 
  updateUserLocation, 
  updateUserLocationByUsername, 
  getNearbyUsers, // Ensure this is imported
  getOnlineUsers,
  setUserOffline,
  getUserByUsername,
  storeLocationHistory // <-- Make sure this is imported!
} = require('./database');
const AppError = require('./errors');
const LocationManager = require('./location');
const jwt = require('jsonwebtoken');
const SECRET = 'your_secret_key'; // Use env variable in production

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: ["http://localhost:3000", "http://10.0.2.2:5000", "*"],
    methods: ["GET", "POST"],
    allowedHeaders: ["*"],
    credentials: true,
    pingTimeout: 60000,
    pingInterval: 25000
  },
  transports: ['websocket', 'polling']
});

const databaseport = process.env.DATABASE_PORT || 5432;
const port = process.env.PORT || 5000; // Change to 5000 to match Flutter client

// Middleware
app.use(cors({
  origin: ["http://localhost:3000", "http://10.0.2.2:5000", "*"],
  credentials: true
}));
app.use(express.json());

// Store user locations in memory (for testing only!)
const locations = {};

// Store connected users and their socket IDs
const connectedUsers = new Map();

// Haversine formula to calculate distance in kilometers between two points
function getDistanceFromLatLonInKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // Radius of the earth in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) *
    Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Test database connection
app.get('/test', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW()');
    res.json({ status: 'success', time: result.rows[0].now });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

app.get('/', (req, res) => {
  res.send('Hello from Finder Backend (no Redis yet)!');
});

// Registration route
app.post('/register', async (req, res, next) => {
  console.log('POST /register called', req.body); // Debug log
  try {
    const user = await insertUser(req.body);
    res.status(201).json({
      status: 'success',
      data: user
    });
  } catch (err) {
    next(new AppError(err.message, 400));
  }
});

// Login route
app.post('/login', async (req, res, next) => {
  console.log('POST /login called', req.body); // Add this line for debugging
  try {
    const { username, password } = req.body;
    const result = await loginUser({ username, password });
    res.status(200).json(result);
  } catch (err) {
    next(new AppError(err.message, 401));
  }
});

// Add this route if you want to support /users/login as well
app.post('/users/login', async (req, res, next) => {
  console.log('POST /users/login called', req.body);
  try {
    const { username, password } = req.body;
    console.log('Calling loginUser...');
    const result = await loginUser({ username, password });
    console.log('loginUser result:', result);
    res.status(200).json(result);
  } catch (err) {
    console.error('Error in /users/login:', err);
    next(new AppError(err.message, 401));
  }
});

// Get nearby users route
app.get('/users/nearby/:userId', async (req, res, next) => {
  try {
    const { userId } = req.params;
    const { radius } = req.query;
    const nearbyUsers = await getNearbyUsers(userId, radius || 10);
    res.json({
      status: 'success',
      data: nearbyUsers
    });
  } catch (err) {
    next(new AppError(err.message, 400));
  }
});

// Get online users route
app.get('/users/online', async (req, res, next) => {
  try {
    const onlineUsers = await getOnlineUsers();
    res.json({
      status: 'success',
      data: onlineUsers
    });
  } catch (err) {
    next(new AppError(err.message, 400));
  }
});

// Add this route to get user by username
app.get('/users/:username', async (req, res, next) => {
  try {
    const user = await getUserByUsername(req.params.username);
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found' });
    }
    res.json({ status: 'success', data: user });
  } catch (err) {
    next(new AppError(err.message, 400));
  }
});

app.post('/users', async (req, res, next) => {
  console.log('POST /users called', req.body); // Debug log
  try {
    const user = await insertUser(req.body);
    res.status(201).json({
      status: 'success',
      data: user
    });
  } catch (err) {
    next(new AppError(err.message, 400));
  }
});

const locationManager = new LocationManager(io);

io.on('connection', (socket) => {
  console.log('📡 New client connected:', socket.id);
  
  // Debug socket events
  socket.onAny((eventName, ...args) => {
    console.log(`🔄 Socket Event: ${eventName}`, JSON.stringify(args));
  });

  // When user connects, store username instead of userId
  socket.on('user_connected', async (userIdentifier) => {
    // userIdentifier can be username or userId, prefer username if available
    // If you only have userId, you may need to fetch username from DB here
    // For now, assume it's username
    const username = userIdentifier;
    console.log(`👤 User ${username} connected on socket ${socket.id}`);
    connectedUsers.set(socket.id, username);
    locationManager.handleConnection(socket);

    socket.emit('connection_ack', {
      status: 'connected',
      socketId: socket.id,
      username: username
    });
  });

  socket.on('location_update', async (data) => {
    const username = connectedUsers.get(socket.id);
    if (username) {
      try {
        console.log(`📍 Received location update for user ${username}:`, data);
        const result = await updateUserLocationByUsername(username, data.lat, data.lng);
        console.log('Location update result:', result);
        
        socket.emit('location_updated', {
          status: 'success',
          data: result.user
        });

        socket.broadcast.emit('user_moved', {
          username,
          lat: data.lat,
          lng: data.lng
        });
      } catch (error) {
        console.error('❌ Location update error:', error);
        socket.emit('location_error', {
          status: 'error',
          message: error.message
        });
      }
    } else {
      console.error('❌ User not found for socket:', socket.id);
    }
  });

  socket.on('locationUpdate', async (dataArr) => {
    // Get username from connectedUsers map
    const username = connectedUsers.get(socket.id);
    if (!username) {
      socket.emit('error', { message: 'User not associated with this socket.' });
      return;
    }

    const data = dataArr && dataArr[0];
    if (!data) {
      socket.emit('error', { message: 'No location data provided.' });
      return;
    }

    // Accept both lat/lon and lat/lng keys
    const lat = data.lat;
    const lng = data.lon !== undefined ? data.lon : data.lng;

    if (lat === undefined || lng === undefined) {
      socket.emit('error', { message: 'Latitude and longitude are required.' });
      return;
    }

    try {
      await updateUserLocationByUsername(username, lat, lng);
      socket.emit('locationUpdateSuccess', { username, lat, lng });
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // Updated handler for updateLocation event with history tracking
  socket.on('updateLocation', async (dataArr) => {
    console.log('[updateLocation] RAW dataArr:', dataArr);

    // Accept both array and object
    let data;
    if (Array.isArray(dataArr)) {
      data = dataArr[0];
    } else if (typeof dataArr === 'object' && dataArr !== null) {
      data = dataArr;
    } else if (typeof dataArr === 'string') {
      try {
        const parsed = JSON.parse(dataArr);
        data = Array.isArray(parsed) ? parsed[0] : parsed;
      } catch (e) {
        data = undefined;
      }
    }

    if (!data) {
      console.error('[updateLocation] No location data provided.', dataArr);
      socket.emit('error', { message: 'No location data provided.' });
      return;
    }
    const { username, lat, lon } = data;
    if (!username || lat === undefined || lon === undefined) {
      console.error('[updateLocation] Missing required fields:', { username, lat, lon });
      socket.emit('error', { message: 'Username, latitude, and longitude are required.' });
      return;
    }
    try {
      console.log(`[updateLocation] Attempting to store:`, { username, lat, lon });
      const result = await storeLocationHistory(username, lat, lon);

      if (!result || !result.user) {
        console.error(`[updateLocation] No result returned from storeLocationHistory`);
        socket.emit('error', { message: 'Failed to store location (no result)' });
        return;
      }

      // Log the SQL result for debugging
      console.log(`[updateLocation] SQL result:`, result.user);

      // Emit success to the sender
      socket.emit('locationUpdateSuccess', {
        status: 'success',
        data: {
          username: result.user.username,
          lat: result.user.location_lat,
          lon: result.user.location_lng,
          timestamp: result.user.timestamp
        }
      });

      // Broadcast to other users
      socket.broadcast.emit('userLocationUpdated', {
        username: result.user.username,
        lat: result.user.location_lat,
        lon: result.user.location_lng,
        timestamp: result.user.timestamp
      });

      console.log(`✅ [updateLocation] Location stored for ${username}:`, {
        lat: result.user.location_lat,
        lon: result.user.location_lng,
        timestamp: result.user.timestamp
      });

    } catch (err) {
      console.error(`❌ [updateLocation] Error storing location for ${username}:`, err);
      socket.emit('error', {
        message: 'Failed to update location',
        details: err.message
      });
    }
  });

  // Add this handler for sendLocation event (matches Flutter payload)
  socket.on('sendLocation', async (payload) => {
    const { username, lat, lon } = payload || {};
    if (!username || lat === undefined || lon === undefined) {
      socket.emit('error', { message: 'Username, latitude, and longitude are required.' });
      return;
    }

    try {
      console.log(`🔄 ${username} updated location: { lat: ${lat}, lon: ${lon} }`);
      await updateUserLocationByUsername(username, lat, lon);
      socket.emit('locationUpdateSuccess', { username, lat, lon });
    } catch (err) {
      socket.emit('error', { message: err.message });
    }
  });

  // Handler for automatic location storage
  socket.on('autoLocationUpdate', async (data) => {
    // Accepts: { username, lat, lon }
    const { username, lat, lon } = data || {};
    if (!username || lat === undefined || lon === undefined) {
      socket.emit('error', { message: 'Username, latitude, and longitude are required.' });
      return;
    }

    try {
      console.log(`[autoLocationUpdate] Attempting to store:`, { username, lat, lon });
      const result = await storeLocationHistory(username, lat, lon);

      if (!result || !result.user) {
        console.error(`[autoLocationUpdate] No result returned from storeLocationHistory`);
        socket.emit('error', { message: 'Failed to store location (no result)' });
        return;
      }

      // Emit confirmation to sender
      socket.emit('autoLocationUpdateSuccess', {
        status: 'success',
        data: {
          username: result.user.username,
          lat: result.user.location_lat,
          lon: result.user.location_lng,
          timestamp: result.user.timestamp
        }
      });

      // Broadcast to others
      socket.broadcast.emit('userLocationUpdated', {
        username: result.user.username,
        lat: result.user.location_lat,
        lon: result.user.location_lng,
        timestamp: result.user.timestamp
      });

      console.log(`✅ [auto] Location stored for ${username}:`, {
        lat: result.user.location_lat,
        lon: result.user.location_lng,
        timestamp: result.user.timestamp
      });

    } catch (err) {
      console.error(`❌ [auto] Error storing location for ${username}:`, err);
      socket.emit('error', {
        message: 'Failed to auto-store location',
        details: err.message
      });
    }
  });

  // Handler for client-requested nearby users
  socket.on('getNearbyUsersRequest', async (payload) => {
    // Accepts: { userId, lat, lon, radius }
    const { userId, lat, lon, radius } = payload || {};
    if (!userId || lat === undefined || lon === undefined) {
      socket.emit('error', { message: 'userId, lat, and lon are required.' });
      return;
    }
    try {
      // getNearbyUsers(userId, radius) or getNearbyUsers(userId, lat, lon, radius)
      // Use your actual getNearbyUsers signature
      const users = await getNearbyUsers(userId, lat, lon, radius || 1);
      socket.emit('nearbyUsersResponse', {
        status: 'success',
        users
      });
    } catch (err) {
      console.error('Error in getNearbyUsersRequest:', err);
      socket.emit('nearbyUsersResponse', {
        status: 'error',
        message: err.message
      });
    }
  });

  socket.on('error', (error) => {
    console.error('🔴 Socket error:', error);
  });

  socket.on('disconnect', async (reason) => {
    console.log(`📴 Client disconnected: ${socket.id}, reason: ${reason}`);
    const username = connectedUsers.get(socket.id);
    if (username) {
      try {
        await setUserOffline(username);
        connectedUsers.delete(socket.id);
      } catch (error) {
        console.error('Error setting user offline:', error);
      }
    }
  });
});

// Add this before the 404 handler for debugging unmatched requests
app.use((req, res, next) => {
  console.log(`Unmatched request: ${req.method} ${req.originalUrl}`);
  next();
});

// Add this 404 handler before the global error handler
app.use((req, res, next) => {
  res.status(404).json({
    status: 'error',
    message: 'Not Found'
  });
});

// Global error handler
app.use((err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  res.status(err.statusCode).json({
    status: err.status,
    message: err.message
  });
});

// Initialize server and test database connection
const startServer = async () => {
    try {
        console.log('📌 Initializing database connection...');
        await initDatabase();
        
        httpServer.listen(port, '0.0.0.0', () => {
            console.log(`🚀 Server is running at http://0.0.0.0:${port}`);
            console.log(`📡 Socket.IO is ready for connections`);
        });

    } catch (error) {
        console.error('❌ Server startup failed:', error.message);
        console.error('Please check your database connection settings');
        process.exit(1);
    }
};

// Add graceful shutdown
process.on('SIGTERM', () => {
    console.log('🛑 Shutting down gracefully...');
    httpServer.close(() => {
        pool.end();
        process.exit(0);
    });
});

startServer().catch((error) => {
    console.error('💥 Fatal error:', error);
    process.exit(1);
});

