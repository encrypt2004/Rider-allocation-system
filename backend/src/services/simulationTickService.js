import Rider from "../models/Rider.js";
import Order from "../models/Order.js";
import { allocateNextOrder, haversineKm } from "./allocationService.js";

// A rider within 50 metres of its target has arrived.
const arrivalDistanceKm = 0.05;

// An order waiting more than 180 seconds is cancelled.
const orderTimeoutMs = 180000;

// Users who have the demo open right now.
const activeOwners = new Set();

export const markOwnerActive = (ownerId) => {
  activeOwners.add(ownerId.toString());
};

// One second of the simulation, for one user.
const runTick = async (ownerId, io, buildDashboardForTick) => {
  const orders = await Order.find({
    demoOwner: ownerId,
    status: { $in: ["ASSIGNED", "PICKED_UP"] }
  }).populate("restaurant").populate("customer").populate("rider");

  for (const order of orders) {
    const rider = order.rider;
    if (!rider) continue;

    // Before pickup the rider goes to the restaurant, after pickup to the customer.
    let target = order.restaurant.location;
    if (order.status === "PICKED_UP") {
      target = order.customer.location;
    }

    // Move 8 percent of the remaining distance.
    rider.location.lat += (target.lat - rider.location.lat) * 0.08;
    rider.location.lng += (target.lng - rider.location.lng) * 0.08;
    await rider.save();

    // Not close enough yet, so wait for the next tick.
    if (haversineKm(rider.location, target) > arrivalDistanceKm) continue;

    // Arrived at the restaurant, so pick the food up.
    if (order.status === "ASSIGNED") {
      const picked = await Order.findOneAndUpdate(
        { _id: order._id, status: "ASSIGNED" },
        { $set: { status: "PICKED_UP" } }
      );
      if (picked) {
        rider.status = "PICKED_UP";
        await rider.save();
      }
    } else {
      // Arrived at the customer, so the delivery is done and the rider is free.
      const delivered = await Order.findOneAndUpdate(
        { _id: order._id, status: "PICKED_UP" },
        { $set: { status: "DELIVERED" } }
      );
      if (delivered) {
        rider.status = "IDLE";
        rider.recentDeliveries += 1;
        await rider.save();
      }
    }
  }

  // Cancel orders that waited too long for a rider.
  const cutoff = new Date(Date.now() - orderTimeoutMs);
  await Order.updateMany(
    { demoOwner: ownerId, status: "PENDING", createdAt: { $lt: cutoff } },
    { $set: { status: "CANCELLED" } }
  );

  // Give one pending order to the best idle rider.
  await allocateNextOrder(ownerId);

  // Send the new dashboard to that user's browser.
  const dashboard = await buildDashboardForTick(ownerId);
  io.to(`user:${ownerId}`).emit("dashboard:update", dashboard);
};

// Start the clock. server.js calls this once, after the database connects.
export const startSimulationTick = (io, buildDashboardForTick) => {
  setInterval(async () => {
    for (const ownerId of activeOwners) {
      try {
        await runTick(ownerId, io, buildDashboardForTick);
      } catch (error) {
        console.log("Tick failed for", ownerId, error.message);
      }
    }
  }, 1000);
};
