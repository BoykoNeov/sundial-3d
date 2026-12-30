//! Minimal 3-D vector in a local ENU frame: x = east, y = north, z = up.
//! Every direction/point the core returns uses this frame, so the web view
//! only has to project it — it never re-derives astronomy.

use std::ops::{Add, Mul, Sub};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub const ZERO: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 0.0,
    };
    pub const EAST: Self = Self {
        x: 1.0,
        y: 0.0,
        z: 0.0,
    };
    pub const NORTH: Self = Self {
        x: 0.0,
        y: 1.0,
        z: 0.0,
    };
    pub const UP: Self = Self {
        x: 0.0,
        y: 0.0,
        z: 1.0,
    };

    pub fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
    pub fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    pub fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    pub fn length(self) -> f64 {
        self.dot(self).sqrt()
    }
    pub fn normalized(self) -> Self {
        let l = self.length();
        if l < 1e-12 {
            Self::ZERO
        } else {
            self * (1.0 / l)
        }
    }
    /// Rotate clockwise seen from above (compass sense: north -> east).
    /// A positive angle increases a compass azimuth.
    pub fn rotate_clockwise_about_up(self, deg: f64) -> Self {
        let (s, c) = deg.to_radians().sin_cos();
        Self::new(self.x * c + self.y * s, -self.x * s + self.y * c, self.z)
    }
    /// Rodrigues rotation about a unit axis, right-hand rule, degrees.
    pub fn rotate_about_axis(self, axis: Self, deg: f64) -> Self {
        let (s, c) = deg.to_radians().sin_cos();
        self * c + axis.cross(self) * s + axis * (axis.dot(self) * (1.0 - c))
    }
}

impl Add for Vec3 {
    type Output = Self;
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
}
impl Sub for Vec3 {
    type Output = Self;
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
}
impl Mul<f64> for Vec3 {
    type Output = Self;
    fn mul(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k, self.z * k)
    }
}
