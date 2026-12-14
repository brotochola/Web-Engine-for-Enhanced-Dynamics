// Per-person multipliers for sidewalk follow, separation, and speed cap.


const { Component } = WEED;

export class CityPersonComponent extends Component {
  static ARRAY_SCHEMA = {
    flowFollow: Float32Array,
    separation: Float32Array,
    maxSpeed: Float32Array,
  };
}
