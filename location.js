const { updateUserLocation, getNearbyUsers, setUserOnlineStatus, getUserById } = require('./database');

class LocationManager {
    constructor(io) {
        this.io = io;
        this.connectedUsers = new Map(); // userId -> socketId
        this.userLocations = new Map(); // userId -> {lat, lon, lastUpdate}
        this.locationIntervals = new Map(); // socketId -> intervalId
    }

    // Handle new socket connection
    handleConnection(socket) {
        socket.on('authenticate', (userId) => this.authenticateUser(socket, userId));
        socket.on('locationUpdate', (data) => this.handleLocationUpdate(socket, data));
        socket.on('location_update', async (data) => {
            try {
                const { userId, lat, lng } = data;
                await this.startLocationUpdates(socket.id, userId, lat, lng);
            } catch (error) {
                console.error('Location update error:', error);
            }
        });
        socket.on('disconnect', () => {
            this.handleDisconnect(socket);
            this.clearLocationInterval(socket.id);
        });
    }

    // Authenticate user and store socket mapping
    async authenticateUser(socket, userId) {
        try {
            // Validate userId format
            const id = parseInt(userId, 10);
            if (isNaN(id)) {
                throw new Error('Invalid user ID format');
            }

            console.log(`👤 User ${id} authenticated on socket ${socket.id}`);
            
            // Store socket mapping first
            this.connectedUsers.set(id, socket.id);
            socket.userId = id;

            try {
                // Try to get user details
                const userDetails = await getUserById(id);
                
                // Try to set online status if supported
                try {
                    await setUserOnlineStatus(id, true);
                } catch (statusError) {
                    console.log('Online status update not supported:', statusError.message);
                }

                // Send user details back
                socket.emit('authenticated', {
                    status: 'success',
                    user: userDetails
                });

            } catch (error) {
                // Even if getting details fails, keep the socket connection
                console.error('Error getting user details:', error);
                socket.emit('authenticated', {
                    status: 'partial',
                    message: 'Connected but full user details unavailable'
                });
            }

        } catch (error) {
            console.error('Authentication error:', error);
            socket.emit('authError', {
                status: 'error',
                message: 'Authentication failed'
            });
        }
    }

    // Handle location updates
    async handleLocationUpdate(socket, data) {
        const { userId, lat, lon } = data;
        
        // Validate userId format
        const id = parseInt(userId, 10);
        if (isNaN(id)) {
            return socket.emit('locationError', { 
                message: 'Invalid user ID format',
                details: 'User ID must be a number'
            });
        }

        if (!userId || lat === undefined || lon === undefined) {
            return socket.emit('locationError', { message: 'Invalid location data' });
        }

        try {
            // Update database with validated id
            const updatedUser = await updateUserLocation(id, lat, lon);
            
            // Update in-memory location
            this.userLocations.set(id, {
                lat,
                lon,
                lastUpdate: Date.now()
            });

            // Get and notify nearby users
            await this.notifyNearbyUsers(id, lat, lon);
            
            // Confirm update to sender
            socket.emit('locationUpdated', {
                status: 'success',
                timestamp: Date.now()
            });

        } catch (error) {
            console.error('Location update error:', error);
            socket.emit('locationError', {
                message: 'Failed to update location'
            });
        }
    }

    // Notify users about nearby peers
    async notifyNearbyUsers(userId, lat, lon) {
        try {
            const nearbyUsers = await getNearbyUsers(userId, lat, lon, 1);
            
            // Send to the user who updated their location
            const userSocketId = this.connectedUsers.get(userId);
            if (userSocketId) {
                this.io.to(userSocketId).emit('nearbyUsers', {
                    status: 'success',
                    users: nearbyUsers
                });
            }

            // Notify nearby users about this user
            nearbyUsers.forEach(nearby => {
                const nearbySocketId = this.connectedUsers.get(nearby.id);
                if (nearbySocketId) {
                    this.io.to(nearbySocketId).emit('userNearby', {
                        userId,
                        lat,
                        lon,
                        distance: nearby.distance
                    });
                }
            });

        } catch (error) {
            console.error('Error notifying nearby users:', error);
        }
    }

    // Handle disconnection
    async handleDisconnect(socket) {
        if (socket.userId) {
            try {
                // Set user as offline in database
                await setUserOnlineStatus(socket.userId, false);
                this.connectedUsers.delete(socket.userId);
                this.userLocations.delete(socket.userId);
                console.log(`❌ User ${socket.userId} disconnected`);
            } catch (error) {
                console.error('Error handling disconnect:', error);
            }
        }
    }

    // Get all active users' locations
    getActiveLocations() {
        return Array.from(this.userLocations.entries()).map(([userId, location]) => ({
            userId,
            ...location
        }));
    }

    // Start location updates every 3 seconds
    async startLocationUpdates(socketId, userId, lat, lng) {
        // Clear existing interval if any
        this.clearLocationInterval(socketId);

        // Validate location data
        if (!userId || lat === undefined || lng === undefined) {
            console.error('Invalid location data:', { userId, lat, lng });
            return;
        }

        // Initial update
        try {
            console.log(`📍 Initial location update for user ${userId}:`, { lat, lng });
            const result = await updateUserLocation(userId, lat, lng);
            console.log('Initial update result:', result);
        } catch (error) {
            console.error('Initial location update failed:', error);
            return;
        }

        // Set new interval
        const intervalId = setInterval(async () => {
            try {
                const result = await updateUserLocation(userId, lat, lng);
                console.log(`📍 Periodic location update for user ${userId}:`, { lat, lng });
                this.io.to(socketId).emit('location_updated', {
                    status: 'success',
                    data: result.user
                });
            } catch (error) {
                console.error('Location update failed:', error);
                this.clearLocationInterval(socketId);
            }
        }, 3000);

        this.locationIntervals.set(socketId, intervalId);
    }

    // Clear location update interval
    clearLocationInterval(socketId) {
        const intervalId = this.locationIntervals.get(socketId);
        if (intervalId) {
            clearInterval(intervalId);
            this.locationIntervals.delete(socketId);
        }
    }
}

module.exports = LocationManager;
