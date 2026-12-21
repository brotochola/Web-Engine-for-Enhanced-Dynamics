// CarScene.js - Car physics demo scene
// Single ShapeType.Box chassis per car (Phaser-style top-down forces)

import { AICar } from './gameObjects/aiCar.js';
import { PlayerCar } from './gameObjects/playerCar.js';
import { Rock } from '/demos/predatorScene/gameObjects/rock.js';

import { PersonThatFollowsAFlowfield } from './gameObjects/personThatFollowsAFlowfield.js';

const { LAYER_KIND, NavGrid, rng } = WEED;
const excludedLPCAnimations = [
    'spellcast_up',
    'spellcast_left',
    'spellcast_down',
    'spellcast_right',
    'thrust_up',
    'thrust_left',
    'thrust_down',
    'thrust_right',
    // "slash_up",
    // "slash_left",
    // "slash_down",
    // "slash_right",
    'climb',
    'emote_up',
    'emote_left',
    'emote_down',
    'emote_right',
];
export class CarScene extends WEED.Scene {
    // ========================================
    // STATIC SCENE CONFIGURATION
    // ========================================

    static config = {
        worldWidth: 49968,
        worldHeight: 9984,
        seed: 123456,

        debug: {
            maxDebugDrawEntries: 30192,
            collectDetailedStats: true,
        },
        // Spatial hash grid configuration
        spatial: {
            cellSize: 128,
            maxNeighbors: 512,
            maxEntitiesPerCell: 128,
            numberOfSpatialWorkers: 1,
            noLimitFPS: false,
        },

        particle: {
            noLimitFPS: false,
            maxParticlesPerThread: 10000,
            decals: true,
            decalsTileSize: 256,
            decalsResolution: 0.5,
        },

        decoration: {
            maxDecorations: 20000,
        },

        // Logic configuration
        logic: {
            noLimitFPS: false,
            numberOfLogicWorkers: 1,
            staggeredUpdates: true,
        },

        // Physics configuration
        physics: {
            subStepCount: 0,
            noLimitFPS: false,
            maxJoints: 0,

            gravity: { x: 0, y: 0 },
            sleeping: true,
            // fixedFps: 60,
        },

        renderer: {
            backend: 'webgl',
            noLimitFPS: false,
            ySort: true,
            // fixedFps: 60,
        },

        preRender: {
            noLimitFPS: false,
            cullingRatio: 0.1,
            startFadingDecorationsAtZoom: 0.5,
            hideDecorationsAtZoom: 0.25,
            // fixedFps: 120
        },

        lighting: {
            enabled: false,
        },

        navigation: {
            enabled: true,
            cellSize: 64,
        },

        layers: {
            ground: {
                kind: LAYER_KIND.TILEMAP,
                tilemap: 'roads_tilemap',
                scale: 1,
                zIndex: 0.5,
            },
        },
    };

    // ========================================
    // STATIC ASSETS CONFIGURATION
    // ========================================
    // The one sound this scene plays: a run-over person's cry, one of four recordings each time.
    static audios = {
        dolor: {
            src: ['/demos/audios/dolor1.mp3', '/demos/audios/dolor2.mp3', '/demos/audios/dolor3.mp3', '/demos/audios/dolor4.mp3'],
            volume: 0.8,
            pitch: [0.9, 1.1],
        },
    };
    static assets = {
        textures: {
            smoke: '/demos/img/smoke.png',
            rock1: '/demos/img/rock1.png',
            rock2: '/demos/img/rock2.png',
            rock3: '/demos/img/rock3.png',
            rock4: '/demos/img/rock4.png',
            blood: '/demos/img/blood.png',
        },
        spritesheets: {
            // The cars: demos/img/autos sheets (MinZiin's TopDown Vehicles, CC BY 4.0), named as there (Car reads each
            // one's anchor and box from its index.js).
            hatch_rojo: {
                json: '/demos/img/autos/hatch_rojo.json',
                png: '/demos/img/autos/hatch_rojo.png',
            },
            taxi: {
                json: '/demos/img/autos/taxi.json',
                png: '/demos/img/autos/taxi.png',
            },
            sedan_negro: {
                json: '/demos/img/autos/sedan_negro.json',
                png: '/demos/img/autos/sedan_negro.png',
            },
            sedan_blanco: {
                json: '/demos/img/autos/sedan_blanco.json',
                png: '/demos/img/autos/sedan_blanco.png',
            },
            hatch_azul: {
                json: '/demos/img/autos/hatch_azul.json',
                png: '/demos/img/autos/hatch_azul.png',
            },
            policia: {
                json: '/demos/img/autos/policia.json',
                png: '/demos/img/autos/policia.png',
            },
            // quemado_sedan: {
            //     json: '/demos/img/autos/quemado_sedan.json',
            //     png: '/demos/img/autos/quemado_sedan.png',
            // },
            civil1: {
                json: '/demos/img/civil1.json',
                png: '/demos/img/civil1.png',
                excludeAnimations: excludedLPCAnimations,
            },
            civil2: {
                json: '/demos/img/civil1.json',
                png: '/demos/img/civil2.png',
                excludeAnimations: excludedLPCAnimations,
            },
            civil3: {
                json: '/demos/img/civil1.json',
                png: '/demos/img/civil3.png',
                excludeAnimations: excludedLPCAnimations,
            },
        },
        tilemaps: {
            roads_tilemap: {
                json: '/demos/map_n_flowfield/tilemap2.json',
                png: '/demos/img/tilemap/2.png',
            },
        },
        flowfields: {
            sidewalks: '/demos/map_n_flowfield/sidewalks_flowfield_2.json',
            roads: '/demos/map_n_flowfield/roads_flowfield_2.json'
        },
    };

    // ========================================
    // STATIC ENTITY REGISTRATION
    // ========================================

    static entities = [
        [AICar, 1000],    // NPC cars following player via flowfield - must load before PlayerCar
        [PlayerCar, 1],   // Player-controlled car (only 1)
        [Rock, 1000],
        [PersonThatFollowsAFlowfield, 5000]
    ];

    // ========================================
    // INSTANCE LIFECYCLE HOOKS
    // ========================================

    constructor(game) {
        super(game);
        this.playerCar = null;
    }

    createNavGridForTheFlowField() {
        NavGrid.updateNavGrid([
            ...Rock.getAllActive(),
        ]);
    }

    // No preload(): the scene has no infrastructure to set up before its world (its tilemap is declared in config.layers).

    /** The world: the player's car, the AI cars and the people (none is serializable, so all of it is create's). */
    create() {
        const centerX = this.config.worldWidth / 2;
        const centerY = this.config.worldHeight / 2;

        this.playerCar = PlayerCar.spawn({
            x: 100,
            y: 100,
            sprite: 'policia',
        });

        const carSprites = ['hatch_rojo', 'taxi', 'sedan_negro', 'sedan_blanco', 'hatch_azul'];

        for (let i = 0; i < 20; i++) {
            const offsetX = 1000 + i * 100;
            const offsetY = 500 + i * 30
            const sprite = carSprites[Math.floor(rng() * carSprites.length)];

            AICar.spawn({
                x: offsetX,
                y: offsetY,
                sprite: sprite,
            });
        }

        // The people start on the sidewalks: a random point of the square round the people's centre, tried again until
        // the sidewalks' field has a direction there (the field is empty off the sidewalks, where a person never walks;
        // within 1 000 px of that centre there is no sidewalk at all, within 3 000 px about a fifth of the square).
        const peopleCenterX = centerX - 1000;
        const peopleSpawnRadius = 3000;
        const sidewalks = NavGrid.getStaticFlowfieldHandle(PersonThatFollowsAFlowfield.flowfieldName);
        const sidewalkDirection = new Float64Array(2);
        for (let i = 0; i < 1000; i++) {
            let x = peopleCenterX;
            let y = centerY;
            for (let attempt = 0; attempt < 100; attempt++) {
                x = peopleCenterX + (rng() * 2 - 1) * peopleSpawnRadius;
                y = centerY + (rng() * 2 - 1) * peopleSpawnRadius;
                NavGrid.sampleStaticFlowfield(sidewalks, x, y, sidewalkDirection);
                if (sidewalkDirection[0] !== 0 || sidewalkDirection[1] !== 0) break;
            }
            PersonThatFollowsAFlowfield.spawn({ x, y });
        }

        this.createNavGridForTheFlowField();

        console.log('🚗 CarScene: Player car and AI cars spawned! Drive with WASD/Arrow keys - AI cars follow you via flowfield pathfinding.');
    }

    update(dtRatio, deltaTime, accumulatedTime, frameNumber) {
        // if (frameNumber % 300 === 0) {
        //     this.createNavGridForTheFlowField()
        // }

    }

}
