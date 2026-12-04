//! Comprehensive unit & validation parity tests for `sim-core` domain types and `ValidatedNetlist::try_from` (`STYLE-TEST-001`).

use std::error::Error;

use sim_core::{
    BitWidth, ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind,
    InputPayload, LoadMode, LogicLevel, MemoryChunk, MemoryOffset, NetlistError, NetlistGeneration,
    NodeCount, NodeId, PinDirection, PinIndex, PokeOutcome, RawComponent, RawComponentParams,
    RawMemoryChunk, RawNetlist, RawPinBinding, SchemaVersion, StepClockOutcome, Tick, TickCount,
    ValidatedNetlist, MAX_COMPONENT_OUTPUTS, MAX_SAFE_COMPONENT_ID, SUPPORTED_SCHEMA_VERSION,
};

fn pin(node: u32) -> RawPinBinding {
    RawPinBinding {
        bit_width: 1,
        nodes: vec![node],
    }
}

fn comp(
    id: u64,
    type_id: &str,
    inputs: Vec<RawPinBinding>,
    outputs: Vec<RawPinBinding>,
    params: RawComponentParams,
) -> RawComponent {
    RawComponent {
        id,
        type_id: type_id.to_string(),
        inputs,
        outputs,
        params,
    }
}

fn base_netlist(node_count: u32, components: Vec<RawComponent>) -> RawNetlist {
    RawNetlist {
        schema_version: 1,
        netlist_generation: 1,
        node_count,
        components,
    }
}

#[test]
fn logic_level_and_domain_enums_cover_all_variants() {
    assert_eq!(LogicLevel::Low.invert(), LogicLevel::High);
    assert_eq!(LogicLevel::High.invert(), LogicLevel::Low);
    assert_eq!(LogicLevel::from_u8(0), Some(LogicLevel::Low));
    assert_eq!(LogicLevel::from_u8(1), Some(LogicLevel::High));
    assert_eq!(LogicLevel::from_u8(2), None);
    assert_eq!(LogicLevel::from_u8(u8::MAX), None);
    assert_eq!(LogicLevel::Low.as_u8(), 0);
    assert_eq!(LogicLevel::High.as_u8(), 1);

    assert_eq!(InputKind::from_u8(0), None);
    assert_eq!(InputKind::from_u8(1), Some(InputKind::ButtonSet));
    assert_eq!(InputKind::from_u8(2), Some(InputKind::SwitchSet));
    assert_eq!(InputKind::from_u8(3), Some(InputKind::ByteSet));
    assert_eq!(InputKind::from_u8(4), None);
    assert_eq!(InputKind::ButtonSet.as_u8(), 1);
    assert_eq!(InputKind::SwitchSet.as_u8(), 2);
    assert_eq!(InputKind::ByteSet.as_u8(), 3);

    assert_eq!(ByteValue::ZERO, ByteValue(0));
    let sample_byte = ByteValue(0b1010_1100);
    let expected_bits = [
        LogicLevel::Low,
        LogicLevel::Low,
        LogicLevel::High,
        LogicLevel::High,
        LogicLevel::Low,
        LogicLevel::High,
        LogicLevel::Low,
        LogicLevel::High,
        LogicLevel::Low,
    ];
    for (idx, exp) in expected_bits.iter().enumerate() {
        assert_eq!(
            sample_byte.bit(PinIndex(u8::try_from(idx).unwrap_or(u8::MAX))),
            *exp
        );
    }
    assert_eq!(
        InputPayload::Bit(LogicLevel::High),
        InputPayload::Bit(LogicLevel::High)
    );
    assert_eq!(
        InputPayload::Byte(sample_byte),
        InputPayload::Byte(ByteValue(0xAC))
    );

    assert_eq!(StepClockOutcome::ClockEdgeReached.as_u32(), 1);
    assert_eq!(StepClockOutcome::NoClocks.as_u32(), 2);
    assert_eq!(StepClockOutcome::BudgetExhausted.as_u32(), 3);

    assert_eq!(PinDirection::Input.as_str(), "input");
    assert_eq!(PinDirection::Output.as_str(), "output");
    assert_eq!(PinDirection::Input.to_string(), "input");
    assert_eq!(PinDirection::Output.to_string(), "output");

    assert_ne!(LoadMode::ColdReset, LoadMode::PreserveState);
    assert_ne!(PokeOutcome::Applied, PokeOutcome::Ignored);
    assert_eq!(BitWidth::ONE, BitWidth(1));
    assert_eq!(SUPPORTED_SCHEMA_VERSION, SchemaVersion(1));
    assert_eq!(Tick(0), Tick(0));
    assert_eq!(TickCount(42), TickCount(42));
}

#[test]
fn semantic_newtype_boundaries_are_enforced() {
    assert_eq!(MAX_SAFE_COMPONENT_ID, 9_007_199_254_740_991);
    assert_eq!(ComponentId::new(0), None);
    assert_eq!(ComponentId::new(1), Some(ComponentId(1)));
    assert_eq!(
        ComponentId::new(MAX_SAFE_COMPONENT_ID),
        Some(ComponentId(MAX_SAFE_COMPONENT_ID))
    );
    assert_eq!(ComponentId::new(MAX_SAFE_COMPONENT_ID + 1), None);
    assert_eq!(ComponentId::new(u64::MAX), None);

    assert_eq!(HalfPeriodTicks::new(0), None);
    let Some(hp_one) = HalfPeriodTicks::new(1) else {
        panic!("HalfPeriodTicks::new(1) must succeed");
    };
    assert_eq!(hp_one.get(), 1);
    let Some(hp_max) = HalfPeriodTicks::new(u64::MAX) else {
        panic!("HalfPeriodTicks::new(u64::MAX) must succeed");
    };
    assert_eq!(hp_max.get(), u64::MAX);

    assert_eq!(NetlistGeneration::new(0), None);
    let Some(gen_one) = NetlistGeneration::new(1) else {
        panic!("NetlistGeneration::new(1) must succeed");
    };
    assert_eq!(gen_one.get(), 1);
    let Some(gen_max) = NetlistGeneration::new(u32::MAX) else {
        panic!("NetlistGeneration::new(u32::MAX) must succeed");
    };
    assert_eq!(gen_max.get(), u32::MAX);
}

#[test]
fn component_kind_id_catalog_metadata_matches_spec() {
    let cases = [
        (
            "gate_not",
            ComponentKindId::GateNot,
            1_u8,
            1_u8,
            &["in"][..],
            &["out"][..],
        ),
        (
            "gate_and",
            ComponentKindId::GateAnd,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_nand",
            ComponentKindId::GateNand,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_or",
            ComponentKindId::GateOr,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_nor",
            ComponentKindId::GateNor,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_xor",
            ComponentKindId::GateXor,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        ("io_button", ComponentKindId::IoButton, 0, 1, &[], &["out"]),
        ("io_switch", ComponentKindId::IoSwitch, 0, 1, &[], &["out"]),
        ("io_clock", ComponentKindId::IoClock, 0, 1, &[], &["out"]),
        ("io_led", ComponentKindId::IoLed, 1, 0, &["in"], &[]),
        (
            "ff_d",
            ComponentKindId::FfD,
            2,
            2,
            &["d", "clk"],
            &["q", "q_bar"],
        ),
        (
            "ff_sr",
            ComponentKindId::FfSr,
            3,
            2,
            &["s", "clk", "r"],
            &["q", "q_bar"],
        ),
        (
            "ff_jk",
            ComponentKindId::FfJk,
            3,
            2,
            &["j", "clk", "k"],
            &["q", "q_bar"],
        ),
        (
            "ff_t",
            ComponentKindId::FfT,
            2,
            2,
            &["t", "clk"],
            &["q", "q_bar"],
        ),
        (
            "seq_latch_8",
            ComponentKindId::SeqLatch8,
            9,
            8,
            &["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "en"],
            &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7"],
        ),
        (
            "seq_counter_8",
            ComponentKindId::SeqCounter8,
            2,
            8,
            &["clk", "rst"],
            &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7"],
        ),
        (
            "arith_adder_8",
            ComponentKindId::ArithAdder8,
            17,
            9,
            &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "cin",
            ],
            &[
                "sum0", "sum1", "sum2", "sum3", "sum4", "sum5", "sum6", "sum7", "cout",
            ],
        ),
        (
            "io_input_8",
            ComponentKindId::IoInput8,
            0,
            8,
            &[],
            &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7",
            ],
        ),
        (
            "io_7seg",
            ComponentKindId::Io7Seg,
            8,
            0,
            &["a", "b", "c", "d", "e", "f", "g", "dp"],
            &[],
        ),
        (
            "io_color_led",
            ComponentKindId::IoColorLed,
            8,
            0,
            &["b0", "b1", "g0", "g1", "g2", "r0", "r1", "r2"],
            &[],
        ),
        (
            "io_scope_8",
            ComponentKindId::IoScope8,
            8,
            0,
            &["in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7"],
            &[],
        ),
        (
            "seq_roll_latch_8",
            ComponentKindId::SeqRollLatch8,
            14,
            9,
            &[
                "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "load", "dir", "cin", "thru_c",
                "clk", "rst",
            ],
            &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "cout"],
        ),
        (
            "mux_2to1_1",
            ComponentKindId::Mux2To1_1,
            3,
            1,
            &["a", "b", "sel"],
            &["out"],
        ),
        (
            "mux_2to1_4",
            ComponentKindId::Mux2To1_4,
            9,
            4,
            &["a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3", "sel"],
            &["out0", "out1", "out2", "out3"],
        ),
        (
            "mux_2to1_8",
            ComponentKindId::Mux2To1_8,
            17,
            8,
            &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "sel",
            ],
            &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7",
            ],
        ),
        (
            "mux_4to1_1",
            ComponentKindId::Mux4To1_1,
            6,
            1,
            &["a", "b", "c", "d", "sel0", "sel1"],
            &["out"],
        ),
        (
            "mux_4to1_4",
            ComponentKindId::Mux4To1_4,
            18,
            4,
            &[
                "a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3", "c0", "c1", "c2", "c3", "d0", "d1",
                "d2", "d3", "sel0", "sel1",
            ],
            &["out0", "out1", "out2", "out3"],
        ),
        (
            "gate_and_4",
            ComponentKindId::GateAnd4,
            4,
            1,
            &["in0", "in1", "in2", "in3"],
            &["out"],
        ),
        (
            "gate_and_8",
            ComponentKindId::GateAnd8,
            8,
            1,
            &["in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7"],
            &["out"],
        ),
        (
            "gate_nor_4",
            ComponentKindId::GateNor4,
            4,
            1,
            &["in0", "in1", "in2", "in3"],
            &["out"],
        ),
        (
            "gate_nor_8",
            ComponentKindId::GateNor8,
            8,
            1,
            &["in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7"],
            &["out"],
        ),
        (
            "gate_xnor",
            ComponentKindId::GateXnor,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "arith_alu_8",
            ComponentKindId::ArithAlu8,
            19,
            12,
            &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "op0", "op1", "op2",
            ],
            &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7", "zero", "carry",
                "neg", "ovf",
            ],
        ),
        (
            "io_ascii_display",
            ComponentKindId::IoAsciiDisplay,
            10,
            0,
            &["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "clk", "rst"],
            &[],
        ),
        (
            "mem_rw_64k",
            ComponentKindId::MemRw64k,
            26,
            8,
            &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10", "a11", "a12",
                "a13", "a14", "a15", "din0", "din1", "din2", "din3", "din4", "din5", "din6",
                "din7", "rw", "clk",
            ],
            &[
                "dout0", "dout1", "dout2", "dout3", "dout4", "dout5", "dout6", "dout7",
            ],
        ),
        (
            "io_dot_matrix_16",
            ComponentKindId::IoDotMatrix16,
            11,
            0,
            &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "val", "clk", "rst",
            ],
            &[],
        ),
    ];

    for (type_id, expected_id, in_arity, out_arity, in_names, out_names) in cases {
        assert_eq!(ComponentKindId::from_type_id(type_id), Some(expected_id));
        assert_eq!(expected_id.as_type_id(), type_id);
        assert_eq!(expected_id.input_arity(), in_arity);
        assert_eq!(expected_id.output_arity(), out_arity);
        assert_eq!(expected_id.input_pin_names(), in_names);
        assert_eq!(expected_id.output_pin_names(), out_names);
        assert_eq!(expected_id.input_pin_names().len(), usize::from(in_arity));
        assert_eq!(expected_id.output_pin_names().len(), usize::from(out_arity));
    }

    assert_eq!(ComponentKindId::from_type_id(""), None);
    assert_eq!(ComponentKindId::from_type_id("gate_magic"), None);
    assert_eq!(ComponentKindId::from_type_id("GATE_NOT"), None);
}

#[test]
fn validates_all_twenty_one_component_kinds_in_single_netlist() {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    let nodes = |start: u32| -> [NodeId; 8] {
        [
            NodeId(start),
            NodeId(start + 1),
            NodeId(start + 2),
            NodeId(start + 3),
            NodeId(start + 4),
            NodeId(start + 5),
            NodeId(start + 6),
            NodeId(start + 7),
        ]
    };

    let raw = RawNetlist {
        schema_version: 1,
        netlist_generation: 42,
        node_count: 55,
        components: vec![
            comp(
                1,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                2,
                "io_switch",
                vec![],
                vec![pin(1)],
                RawComponentParams {
                    default_state: Some(1),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                3,
                "io_clock",
                vec![],
                vec![pin(2)],
                RawComponentParams {
                    half_period_ticks: Some(10),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                4,
                "gate_not",
                vec![pin(0)],
                vec![pin(3)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "gate_and",
                vec![pin(0), pin(1)],
                vec![pin(4)],
                RawComponentParams::default(),
            ),
            comp(
                6,
                "gate_nand",
                vec![pin(1), pin(2)],
                vec![pin(5)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "gate_or",
                vec![pin(2), pin(3)],
                vec![pin(6)],
                RawComponentParams::default(),
            ),
            comp(
                8,
                "gate_nor",
                vec![pin(3), pin(4)],
                vec![pin(7)],
                RawComponentParams::default(),
            ),
            comp(
                9,
                "gate_xor",
                vec![pin(4), pin(5)],
                vec![pin(8)],
                RawComponentParams::default(),
            ),
            comp(
                10,
                "io_led",
                vec![pin(8)],
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "ff_d",
                vec![pin(0), pin(2)],
                vec![pin(9), pin(10)],
                RawComponentParams::default(),
            ),
            comp(
                12,
                "ff_sr",
                vec![pin(0), pin(2), pin(1)],
                vec![pin(11), pin(12)],
                RawComponentParams::default(),
            ),
            comp(
                13,
                "ff_jk",
                vec![pin(0), pin(2), pin(1)],
                vec![pin(13), pin(14)],
                RawComponentParams::default(),
            ),
            comp(
                14,
                "ff_t",
                vec![pin(1), pin(2)],
                vec![pin(15), pin(16)],
                RawComponentParams::default(),
            ),
            comp(
                15,
                "io_input_8",
                vec![],
                pins(17, 8),
                RawComponentParams {
                    value: Some(255),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                16,
                "seq_latch_8",
                {
                    let mut v = pins(17, 8);
                    v.push(pin(1));
                    v
                },
                pins(25, 8),
                RawComponentParams::default(),
            ),
            comp(
                17,
                "seq_counter_8",
                vec![pin(2), pin(0)],
                pins(33, 8),
                RawComponentParams::default(),
            ),
            comp(
                18,
                "arith_adder_8",
                {
                    let mut v = pins(17, 8);
                    v.extend(pins(25, 8));
                    v.push(pin(1));
                    v
                },
                pins(41, 9),
                RawComponentParams::default(),
            ),
            comp(
                19,
                "io_7seg",
                pins(33, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                20,
                "io_color_led",
                pins(41, 8),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                21,
                "io_scope_8",
                pins(25, 8),
                vec![],
                RawComponentParams::default(),
            ),
        ],
    };

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("expected all-21-components netlist to validate");
    };

    assert_eq!(validated.schema_version(), SchemaVersion(1));
    assert_eq!(validated.netlist_generation().get(), 42);
    assert_eq!(validated.node_count(), NodeCount(55));
    assert_eq!(validated.components().len(), 21);

    let Some(hp10) = HalfPeriodTicks::new(10) else {
        panic!("10 is non-zero");
    };
    let expected: Vec<(
        ComponentId,
        ComponentKind,
        Vec<NodeId>,
        ComponentKindId,
        &str,
    )> = vec![
        (
            ComponentId(1),
            ComponentKind::IoButton { output: NodeId(0) },
            vec![NodeId(0)],
            ComponentKindId::IoButton,
            "io_button",
        ),
        (
            ComponentId(2),
            ComponentKind::IoSwitch {
                output: NodeId(1),
                default_state: LogicLevel::High,
            },
            vec![NodeId(1)],
            ComponentKindId::IoSwitch,
            "io_switch",
        ),
        (
            ComponentId(3),
            ComponentKind::IoClock {
                output: NodeId(2),
                half_period: hp10,
            },
            vec![NodeId(2)],
            ComponentKindId::IoClock,
            "io_clock",
        ),
        (
            ComponentId(4),
            ComponentKind::GateNot {
                input: NodeId(0),
                output: NodeId(3),
            },
            vec![NodeId(3)],
            ComponentKindId::GateNot,
            "gate_not",
        ),
        (
            ComponentId(5),
            ComponentKind::GateAnd {
                a: NodeId(0),
                b: NodeId(1),
                output: NodeId(4),
            },
            vec![NodeId(4)],
            ComponentKindId::GateAnd,
            "gate_and",
        ),
        (
            ComponentId(6),
            ComponentKind::GateNand {
                a: NodeId(1),
                b: NodeId(2),
                output: NodeId(5),
            },
            vec![NodeId(5)],
            ComponentKindId::GateNand,
            "gate_nand",
        ),
        (
            ComponentId(7),
            ComponentKind::GateOr {
                a: NodeId(2),
                b: NodeId(3),
                output: NodeId(6),
            },
            vec![NodeId(6)],
            ComponentKindId::GateOr,
            "gate_or",
        ),
        (
            ComponentId(8),
            ComponentKind::GateNor {
                a: NodeId(3),
                b: NodeId(4),
                output: NodeId(7),
            },
            vec![NodeId(7)],
            ComponentKindId::GateNor,
            "gate_nor",
        ),
        (
            ComponentId(9),
            ComponentKind::GateXor {
                a: NodeId(4),
                b: NodeId(5),
                output: NodeId(8),
            },
            vec![NodeId(8)],
            ComponentKindId::GateXor,
            "gate_xor",
        ),
        (
            ComponentId(10),
            ComponentKind::IoLed { input: NodeId(8) },
            vec![],
            ComponentKindId::IoLed,
            "io_led",
        ),
        (
            ComponentId(11),
            ComponentKind::FfD {
                d: NodeId(0),
                clk: NodeId(2),
                q: NodeId(9),
                q_bar: NodeId(10),
            },
            vec![NodeId(9), NodeId(10)],
            ComponentKindId::FfD,
            "ff_d",
        ),
        (
            ComponentId(12),
            ComponentKind::FfSr {
                s: NodeId(0),
                clk: NodeId(2),
                r: NodeId(1),
                q: NodeId(11),
                q_bar: NodeId(12),
            },
            vec![NodeId(11), NodeId(12)],
            ComponentKindId::FfSr,
            "ff_sr",
        ),
        (
            ComponentId(13),
            ComponentKind::FfJk {
                j: NodeId(0),
                clk: NodeId(2),
                k: NodeId(1),
                q: NodeId(13),
                q_bar: NodeId(14),
            },
            vec![NodeId(13), NodeId(14)],
            ComponentKindId::FfJk,
            "ff_jk",
        ),
        (
            ComponentId(14),
            ComponentKind::FfT {
                t: NodeId(1),
                clk: NodeId(2),
                q: NodeId(15),
                q_bar: NodeId(16),
            },
            vec![NodeId(15), NodeId(16)],
            ComponentKindId::FfT,
            "ff_t",
        ),
        (
            ComponentId(15),
            ComponentKind::IoInput8 {
                outputs: nodes(17),
                default_value: ByteValue(255),
            },
            nodes(17).to_vec(),
            ComponentKindId::IoInput8,
            "io_input_8",
        ),
        (
            ComponentId(16),
            ComponentKind::SeqLatch8 {
                d: nodes(17),
                en: NodeId(1),
                q: nodes(25),
            },
            nodes(25).to_vec(),
            ComponentKindId::SeqLatch8,
            "seq_latch_8",
        ),
        (
            ComponentId(17),
            ComponentKind::SeqCounter8 {
                clk: NodeId(2),
                rst: NodeId(0),
                q: nodes(33),
            },
            nodes(33).to_vec(),
            ComponentKindId::SeqCounter8,
            "seq_counter_8",
        ),
        (
            ComponentId(18),
            ComponentKind::ArithAdder8 {
                a: nodes(17),
                b: nodes(25),
                cin: NodeId(1),
                sum: nodes(41),
                cout: NodeId(49),
            },
            {
                let mut v = nodes(41).to_vec();
                v.push(NodeId(49));
                v
            },
            ComponentKindId::ArithAdder8,
            "arith_adder_8",
        ),
        (
            ComponentId(19),
            ComponentKind::Io7Seg {
                segments: nodes(33),
            },
            vec![],
            ComponentKindId::Io7Seg,
            "io_7seg",
        ),
        (
            ComponentId(20),
            ComponentKind::IoColorLed { inputs: nodes(41) },
            vec![],
            ComponentKindId::IoColorLed,
            "io_color_led",
        ),
        (
            ComponentId(21),
            ComponentKind::IoScope8 { inputs: nodes(25) },
            vec![],
            ComponentKindId::IoScope8,
            "io_scope_8",
        ),
    ];

    for (actual, (exp_id, exp_kind, exp_out, exp_kind_id, exp_type_id)) in
        validated.components().iter().zip(expected.iter())
    {
        assert_eq!(actual.id(), *exp_id);
        assert_eq!(actual.kind(), exp_kind);
        assert_eq!(actual.kind().output_nodes().as_slice(), exp_out.as_slice());
        let mut visited = Vec::new();
        actual.kind().for_each_output_node(|n| visited.push(n));
        assert_eq!(visited, *exp_out);
        assert_eq!(actual.kind().kind_id(), *exp_kind_id);
        assert_eq!(actual.kind().as_type_id(), *exp_type_id);
    }
}

#[test]
fn allows_empty_netlists_and_huge_node_count_without_oom() {
    let empty_zero = base_netlist(0, vec![]);
    let Ok(v0) = ValidatedNetlist::try_from(empty_zero) else {
        panic!("node_count == 0 with empty components must be valid");
    };
    assert_eq!(v0.node_count(), NodeCount(0));
    assert!(v0.components().is_empty());

    let empty_positive = base_netlist(16, vec![]);
    let Ok(v16) = ValidatedNetlist::try_from(empty_positive) else {
        panic!("node_count > 0 with empty components must be valid");
    };
    assert_eq!(v16.node_count(), NodeCount(16));
    assert!(v16.components().is_empty());

    let huge_empty = base_netlist(u32::MAX, vec![]);
    let Ok(vhuge) = ValidatedNetlist::try_from(huge_empty) else {
        panic!("node_count == u32::MAX with empty components must succeed without OOM");
    };
    assert_eq!(vhuge.node_count(), NodeCount(u32::MAX));
    assert!(vhuge.components().is_empty());
}

#[test]
fn allows_self_loops_multi_fanout_and_unused_params() {
    let raw = base_netlist(
        3,
        vec![
            comp(
                1,
                "gate_not",
                vec![pin(0)],
                vec![pin(0)],
                RawComponentParams {
                    default_state: Some(99),
                    half_period_ticks: Some(0),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                2,
                "gate_and",
                vec![pin(0), pin(0)],
                vec![pin(1)],
                RawComponentParams::default(),
            ),
            comp(
                3,
                "gate_or",
                vec![pin(0), pin(1)],
                vec![pin(2)],
                RawComponentParams::default(),
            ),
            comp(
                MAX_SAFE_COMPONENT_ID,
                "io_led",
                vec![pin(0)],
                vec![],
                RawComponentParams {
                    default_state: Some(1),
                    half_period_ticks: Some(0),
                    ..RawComponentParams::default()
                },
            ),
        ],
    );

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("self-loop, multi-fanout, MAX_SAFE_COMPONENT_ID, and unused params must be valid");
    };
    assert_eq!(validated.components().len(), 4);
}

#[test]
fn rejects_all_nine_netlist_error_variants_with_accurate_diagnostics() {
    // 1. UnsupportedSchemaVersion
    let err_schema = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 2,
        netlist_generation: 1,
        node_count: 0,
        components: vec![],
    });
    assert_eq!(
        err_schema,
        Err(NetlistError::UnsupportedSchemaVersion { found: 2 })
    );
    if let Err(err) = err_schema {
        assert_eq!(err.diagnostic_kind(), "UnsupportedSchemaVersion");
        assert_eq!(err.component_id(), None);
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
        assert!(err.source().is_none());
        assert!(err.to_string().contains('2'));
    }

    // 2. InvalidComponentId (0 and MAX_SAFE_COMPONENT_ID + 1)
    for bad_id in [0_u64, MAX_SAFE_COMPONENT_ID + 1] {
        let err_id = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                bad_id,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            )],
        ));
        assert_eq!(
            err_id,
            Err(NetlistError::InvalidComponentId { raw_id: bad_id })
        );
        if let Err(err) = err_id {
            assert_eq!(err.diagnostic_kind(), "InvalidComponentId");
            assert_eq!(err.component_id(), None);
            assert_eq!(err.secondary_component_id(), None);
            assert_eq!(err.node_id(), None);
        }
    }

    // 3. DuplicateComponentId
    let err_dup = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![
            comp(
                7,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "io_button",
                vec![],
                vec![pin(1)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err_dup,
        Err(NetlistError::DuplicateComponentId {
            component_id: ComponentId(7),
        })
    );
    if let Err(err) = err_dup {
        assert_eq!(err.diagnostic_kind(), "DuplicateComponentId");
        assert_eq!(err.component_id(), Some(ComponentId(7)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    // 4. UnknownComponentType
    let err_type = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            3,
            "gate_magic",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_type,
        Err(NetlistError::UnknownComponentType {
            component_id: ComponentId(3),
            type_id: "gate_magic".to_string(),
        })
    );
    if let Err(err) = err_type {
        assert_eq!(err.diagnostic_kind(), "UnknownComponentType");
        assert_eq!(err.component_id(), Some(ComponentId(3)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    // 5. InvalidPinArity (Input and Output)
    let err_in_arity = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            4,
            "gate_and",
            vec![pin(0)],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_in_arity,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(4),
            direction: PinDirection::Input,
            expected: 2,
            found: 1,
        })
    );
    if let Err(err) = err_in_arity {
        assert_eq!(err.diagnostic_kind(), "InvalidPinArity");
        assert_eq!(err.component_id(), Some(ComponentId(4)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    let err_out_arity = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            5,
            "io_led",
            vec![pin(0)],
            vec![pin(0)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_out_arity,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(5),
            direction: PinDirection::Output,
            expected: 0,
            found: 1,
        })
    );

    // 6. UnsupportedBitWidth (bit_width != 1 and nodes.len() != 1)
    let err_bw_width = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            6,
            "gate_not",
            vec![RawPinBinding {
                bit_width: 2,
                nodes: vec![0, 1],
            }],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_bw_width,
        Err(NetlistError::UnsupportedBitWidth {
            component_id: ComponentId(6),
            pin: PinIndex(0),
            found_bit_width: 2,
            found_nodes: 2,
        })
    );
    if let Err(err) = err_bw_width {
        assert_eq!(err.diagnostic_kind(), "UnsupportedBitWidth");
        assert_eq!(err.component_id(), Some(ComponentId(6)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    let err_bw_nodes = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            6,
            "gate_and",
            vec![
                pin(0),
                RawPinBinding {
                    bit_width: 1,
                    nodes: vec![],
                },
            ],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_bw_nodes,
        Err(NetlistError::UnsupportedBitWidth {
            component_id: ComponentId(6),
            pin: PinIndex(1),
            found_bit_width: 1,
            found_nodes: 0,
        })
    );

    // 7. NodeOutOfBounds (node_count == 0 and node_id == node_count)
    let err_oob_zero = ValidatedNetlist::try_from(base_netlist(
        0,
        vec![comp(
            8,
            "io_button",
            vec![],
            vec![pin(0)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_oob_zero,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(8),
            node_id: 0,
            node_count: 0,
        })
    );
    if let Err(err) = err_oob_zero {
        assert_eq!(err.diagnostic_kind(), "NodeOutOfBounds");
        assert_eq!(err.component_id(), Some(ComponentId(8)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), Some(0));
    }

    let err_oob_eq = ValidatedNetlist::try_from(base_netlist(
        4,
        vec![comp(
            9,
            "io_led",
            vec![pin(4)],
            vec![],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_oob_eq,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(9),
            node_id: 4,
            node_count: 4,
        })
    );

    // 8. MultiDriverNode
    let err_multi = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                10,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    default_state: Some(0),
                    ..RawComponentParams::default()
                },
            ),
        ],
    ));
    assert_eq!(
        err_multi,
        Err(NetlistError::MultiDriverNode {
            node_id: NodeId(0),
            first_driver: ComponentId(10),
            second_driver: ComponentId(11),
        })
    );
    if let Err(err) = err_multi {
        assert_eq!(err.diagnostic_kind(), "MultiDriverNode");
        assert_eq!(err.component_id(), Some(ComponentId(10)));
        assert_eq!(err.secondary_component_id(), Some(ComponentId(11)));
        assert_eq!(err.node_id(), Some(0));
    }

    // 9. InvalidParam (netlistGeneration == 0, io_switch missing/invalid, io_clock missing/0)
    let err_gen = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: 0,
        node_count: 0,
        components: vec![],
    });
    match &err_gen {
        Err(NetlistError::InvalidParam {
            component_id: None,
            param: "netlistGeneration",
            ..
        }) => {}
        other => panic!("expected netlistGeneration InvalidParam, got {other:?}"),
    }
    if let Err(err) = err_gen {
        assert_eq!(err.diagnostic_kind(), "InvalidParam");
        assert_eq!(err.component_id(), None);
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    for bad_default in [None, Some(2_u8), Some(u8::MAX)] {
        let err_sw = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                12,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    default_state: bad_default,
                    ..RawComponentParams::default()
                },
            )],
        ));
        match &err_sw {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(12)),
                param: "defaultState",
                ..
            }) => {}
            other => {
                panic!("expected defaultState InvalidParam for {bad_default:?}, got {other:?}")
            }
        }
    }

    for bad_hp in [None, Some(0_u64)] {
        let err_clk = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                13,
                "io_clock",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    half_period_ticks: bad_hp,
                    ..RawComponentParams::default()
                },
            )],
        ));
        match &err_clk {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(13)),
                param: "halfPeriodTicks",
                ..
            }) => {}
            other => panic!("expected halfPeriodTicks InvalidParam for {bad_hp:?}, got {other:?}"),
        }
    }
}

#[test]
fn enforces_fail_fast_validation_precedence() {
    // 1. schema_version takes precedence over netlist_generation == 0 and bad component
    let err1 = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 99,
        netlist_generation: 0,
        node_count: 0,
        components: vec![comp(
            0,
            "bad",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    });
    assert_eq!(
        err1,
        Err(NetlistError::UnsupportedSchemaVersion { found: 99 })
    );

    // 2. netlist_generation == 0 takes precedence over InvalidComponentId
    let err2 = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: 0,
        node_count: 0,
        components: vec![comp(
            0,
            "bad",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    });
    match err2 {
        Err(NetlistError::InvalidParam {
            component_id: None,
            param: "netlistGeneration",
            ..
        }) => {}
        other => panic!("expected netlistGeneration InvalidParam, got {other:?}"),
    }

    // 3. Component 0 error takes precedence over Component 1 error
    let err3 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                1,
                "unknown_kind",
                vec![],
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                0,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err3,
        Err(NetlistError::UnknownComponentType {
            component_id: ComponentId(1),
            type_id: "unknown_kind".to_string(),
        })
    );

    // 4. Within a component: input arity -> input bitwidth -> input bounds -> output arity -> output bitwidth -> output bounds -> multi-driver -> params
    let err4 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            1,
            "gate_not",
            vec![],
            vec![pin(99)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err4,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(1),
            direction: PinDirection::Input,
            expected: 1,
            found: 0,
        })
    );

    let err5 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            1,
            "gate_not",
            vec![pin(5)],
            vec![RawPinBinding {
                bit_width: 8,
                nodes: vec![0],
            }],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err5,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(1),
            node_id: 5,
            node_count: 1,
        })
    );

    // Multi-driver checked before params (io_switch with colliding output AND missing defaultState fails on MultiDriverNode)
    let err6 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                1,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                2,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err6,
        Err(NetlistError::MultiDriverNode {
            node_id: NodeId(0),
            first_driver: ComponentId(1),
            second_driver: ComponentId(2),
        })
    );
}

#[test]
fn validates_and_rejects_multi_pin_and_io_input_8_edges() {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };

    // io_input_8 omitted value -> ByteValue(0); Some(255) -> ByteValue(255)
    let ok_net = ValidatedNetlist::try_from(base_netlist(
        16,
        vec![
            comp(
                1,
                "io_input_8",
                vec![],
                pins(0, 8),
                RawComponentParams::default(),
            ),
            comp(
                2,
                "io_input_8",
                vec![],
                pins(8, 8),
                RawComponentParams {
                    value: Some(255),
                    ..RawComponentParams::default()
                },
            ),
        ],
    ));
    let Ok(ok_net) = ok_net else {
        panic!("valid io_input_8 boundaries must succeed");
    };
    assert_eq!(
        ok_net.components()[0].kind(),
        &ComponentKind::IoInput8 {
            outputs: [
                NodeId(0),
                NodeId(1),
                NodeId(2),
                NodeId(3),
                NodeId(4),
                NodeId(5),
                NodeId(6),
                NodeId(7),
            ],
            default_value: ByteValue::ZERO,
        }
    );
    assert_eq!(
        ok_net.components()[1].kind(),
        &ComponentKind::IoInput8 {
            outputs: [
                NodeId(8),
                NodeId(9),
                NodeId(10),
                NodeId(11),
                NodeId(12),
                NodeId(13),
                NodeId(14),
                NodeId(15),
            ],
            default_value: ByteValue(255),
        }
    );

    // io_input_8 value >= 256 -> InvalidParam
    for bad_val in [256_u64, u64::MAX] {
        let err = ValidatedNetlist::try_from(base_netlist(
            8,
            vec![comp(
                3,
                "io_input_8",
                vec![],
                pins(0, 8),
                RawComponentParams {
                    value: Some(bad_val),
                    ..RawComponentParams::default()
                },
            )],
        ));
        match err {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(3)),
                param: "value",
                ..
            }) => {}
            other => panic!("expected value InvalidParam for {bad_val}, got {other:?}"),
        }
    }

    // Self-contention MultiDriverNode on multi-output components (ff_d, io_input_8)
    let err_ff_self = ValidatedNetlist::try_from(base_netlist(
        3,
        vec![comp(
            4,
            "ff_d",
            vec![pin(0), pin(1)],
            vec![pin(2), pin(2)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_ff_self,
        Err(NetlistError::MultiDriverNode {
            node_id: NodeId(2),
            first_driver: ComponentId(4),
            second_driver: ComponentId(4),
        })
    );

    // Arity, bitWidth, and OOB checks on 17-in/9-out arith_adder_8 and 8-in sinks
    let err_adder_arity = ValidatedNetlist::try_from(base_netlist(
        20,
        vec![comp(
            5,
            "arith_adder_8",
            pins(0, 16),
            pins(0, 9),
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_adder_arity,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(5),
            direction: PinDirection::Input,
            expected: 17,
            found: 16,
        })
    );

    let mut bad_bw_inputs = pins(0, 16);
    bad_bw_inputs.push(RawPinBinding {
        bit_width: 8,
        nodes: vec![16],
    });
    let err_adder_bw = ValidatedNetlist::try_from(base_netlist(
        30,
        vec![comp(
            6,
            "arith_adder_8",
            bad_bw_inputs,
            pins(17, 9),
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_adder_bw,
        Err(NetlistError::UnsupportedBitWidth {
            component_id: ComponentId(6),
            pin: PinIndex(16),
            found_bit_width: 8,
            found_nodes: 1,
        })
    );

    let err_scope_oob = ValidatedNetlist::try_from(base_netlist(
        8,
        vec![comp(
            7,
            "io_scope_8",
            vec![
                pin(0),
                pin(1),
                pin(2),
                pin(3),
                pin(4),
                pin(5),
                pin(6),
                pin(8),
            ],
            vec![],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_scope_oob,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(7),
            node_id: 8,
            node_count: 8,
        })
    );
}

fn encode_rfc4648_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        out.push(char::from(TABLE[usize::from(b0 >> 2)]));
        out.push(char::from(
            TABLE[usize::from(((b0 & 0x03) << 4) | (b1 >> 4))],
        ));
        if chunk.len() > 1 {
            out.push(char::from(
                TABLE[usize::from(((b1 & 0x0F) << 2) | (b2 >> 6))],
            ));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(TABLE[usize::from(b2 & 0x3F)]));
        } else {
            out.push('=');
        }
    }
    out
}

#[test]
fn validates_all_fifteen_new_component_kinds_comp_022_to_036() {
    assert_eq!(MAX_COMPONENT_OUTPUTS, 16);
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };

    let raw = RawNetlist {
        schema_version: 1,
        netlist_generation: 2,
        node_count: 100,
        components: vec![
            comp(
                22,
                "seq_roll_latch_8",
                pins(0, 14),
                pins(0, 9),
                RawComponentParams::default(),
            ),
            comp(
                23,
                "mux_2to1_1",
                pins(0, 3),
                pins(9, 1),
                RawComponentParams::default(),
            ),
            comp(
                24,
                "mux_2to1_4",
                pins(0, 9),
                pins(10, 4),
                RawComponentParams::default(),
            ),
            comp(
                25,
                "mux_2to1_8",
                pins(0, 17),
                pins(14, 8),
                RawComponentParams::default(),
            ),
            comp(
                26,
                "mux_4to1_1",
                pins(0, 6),
                pins(22, 1),
                RawComponentParams::default(),
            ),
            comp(
                27,
                "mux_4to1_4",
                pins(0, 18),
                pins(23, 4),
                RawComponentParams::default(),
            ),
            comp(
                28,
                "gate_and_4",
                pins(0, 4),
                pins(27, 1),
                RawComponentParams::default(),
            ),
            comp(
                29,
                "gate_and_8",
                pins(0, 8),
                pins(28, 1),
                RawComponentParams::default(),
            ),
            comp(
                30,
                "gate_nor_4",
                pins(0, 4),
                pins(29, 1),
                RawComponentParams::default(),
            ),
            comp(
                31,
                "gate_nor_8",
                pins(0, 8),
                pins(30, 1),
                RawComponentParams::default(),
            ),
            comp(
                32,
                "gate_xnor",
                pins(0, 2),
                pins(31, 1),
                RawComponentParams::default(),
            ),
            comp(
                33,
                "arith_alu_8",
                pins(0, 19),
                pins(32, 12),
                RawComponentParams::default(),
            ),
            comp(
                34,
                "io_ascii_display",
                pins(0, 10),
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                35,
                "mem_rw_64k",
                pins(0, 26),
                pins(44, 8),
                RawComponentParams {
                    read_only: Some(true),
                    initial_chunks: Some(vec![RawMemoryChunk {
                        offset: 0,
                        data_b64: "SGVsbG8gV29ybGQgICAgIP8=".to_string(),
                    }]),
                    ..RawComponentParams::default()
                },
            ),
            comp(
                36,
                "io_dot_matrix_16",
                pins(0, 11),
                vec![],
                RawComponentParams::default(),
            ),
        ],
    };

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("all 15 new components must validate");
    };
    assert_eq!(validated.components().len(), 15);

    for comp in validated.components() {
        let out_nodes = comp.kind().output_nodes();
        assert_eq!(
            out_nodes.len(),
            usize::from(comp.kind().kind_id().output_arity())
        );
        let mut visited = Vec::new();
        comp.kind().for_each_output_node(|n| visited.push(n));
        assert_eq!(visited.as_slice(), out_nodes.as_slice());
    }

    // Verify 12-output ArithAlu8 OutputNodes specifically
    let alu = &validated.components()[11];
    assert_eq!(alu.kind().kind_id(), ComponentKindId::ArithAlu8);
    assert_eq!(
        alu.kind().output_nodes().as_slice(),
        &(32_u32..44_u32).map(NodeId).collect::<Vec<_>>()
    );

    // Verify MemRw64k decoded chunk
    let mem = &validated.components()[13];
    if let ComponentKind::MemRw64k {
        read_only,
        initial_chunks,
        ..
    } = mem.kind()
    {
        assert!(*read_only);
        assert_eq!(initial_chunks.len(), 1);
        assert_eq!(initial_chunks[0].offset(), MemoryOffset(0));
        assert_eq!(initial_chunks[0].data(), b"Hello World     \xFF");
    } else {
        panic!("expected MemRw64k");
    }
}

#[test]
fn mem_rw_64k_strict_rfc4648_base64_and_initial_chunks_validation() {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };
    let make_mem = |chunks: Option<Vec<RawMemoryChunk>>| {
        ValidatedNetlist::try_from(base_netlist(
            34,
            vec![comp(
                1,
                "mem_rw_64k",
                pins(0, 26),
                pins(26, 8),
                RawComponentParams {
                    initial_chunks: chunks,
                    ..RawComponentParams::default()
                },
            )],
        ))
    };

    // Valid: MemoryChunk::new invariants
    assert!(MemoryChunk::new(MemoryOffset(0), vec![]).is_none());
    assert!(MemoryChunk::new(MemoryOffset(65_535), vec![1, 2]).is_none());
    assert!(MemoryChunk::new(MemoryOffset(65_535), vec![1]).is_some());
    assert!(MemoryChunk::new(MemoryOffset(0), vec![0; 65_536]).is_some());

    // Valid: None, empty [], 1/2/3-byte padding, boundary 65535+1, full 64KiB, disjoint out-of-order
    assert!(make_mem(None).is_ok());
    assert!(make_mem(Some(vec![])).is_ok());
    assert!(make_mem(Some(vec![RawMemoryChunk {
        offset: 65_535,
        data_b64: "QQ==".to_string(),
    }]))
    .is_ok());
    assert!(make_mem(Some(vec![RawMemoryChunk {
        offset: 65_534,
        data_b64: "QUI=".to_string(),
    }]))
    .is_ok());
    assert!(make_mem(Some(vec![
        RawMemoryChunk {
            offset: 100,
            data_b64: "QUJD".to_string(),
        },
        RawMemoryChunk {
            offset: 0,
            data_b64: "QQ==".to_string(),
        },
    ]))
    .is_ok());
    let full_64k = encode_rfc4648_base64(&vec![0xA5_u8; 65_536]);
    assert!(make_mem(Some(vec![RawMemoryChunk {
        offset: 0,
        data_b64: full_64k,
    }]))
    .is_ok());

    // Invalid cases
    let invalid_cases: Vec<Vec<RawMemoryChunk>> = vec![
        // offset > 65535
        vec![RawMemoryChunk {
            offset: 65_536,
            data_b64: "QQ==".to_string(),
        }],
        // offset + len > 65536
        vec![RawMemoryChunk {
            offset: 65_535,
            data_b64: "QUI=".to_string(),
        }],
        // empty dataB64
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "".to_string(),
        }],
        // length not multiple of 4
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ=".to_string(),
        }],
        // invalid padding
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "Q=AA".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "====".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ==QQ==".to_string(),
        }],
        // non-canonical trailing pad bits (RFC 4648 §3.5)
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QR==".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QUJ=".to_string(),
        }],
        // invalid characters (base64url '-' / '_', whitespace, non-ASCII)
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ-=".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ_=".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "QQ==\n".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "Q Q=".to_string(),
        }],
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: "é===".to_string(),
        }],
        // decoded > 65536 bytes
        vec![RawMemoryChunk {
            offset: 0,
            data_b64: encode_rfc4648_base64(&vec![0x11_u8; 65_537]),
        }],
        // overlapping / duplicate chunks
        vec![
            RawMemoryChunk {
                offset: 10,
                data_b64: "QUJD".to_string(),
            },
            RawMemoryChunk {
                offset: 12,
                data_b64: "QQ==".to_string(),
            },
        ],
        vec![
            RawMemoryChunk {
                offset: 0,
                data_b64: "QQ==".to_string(),
            },
            RawMemoryChunk {
                offset: 0,
                data_b64: "Qg==".to_string(),
            },
        ],
    ];

    for bad_chunks in invalid_cases {
        let res = make_mem(Some(bad_chunks.clone()));
        match res {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(1)),
                param: "initialChunks",
                ..
            }) => {}
            other => panic!("expected InvalidParam for {bad_chunks:?}, got {other:?}"),
        }
    }
}

#[test]
fn validates_all_eleven_cpu_component_kinds_comp_037_to_047() {
    let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
        (start..start + count).map(pin).collect()
    };

    let raw = RawNetlist {
        schema_version: 1,
        netlist_generation: 3,
        node_count: 100,
        components: vec![
            comp(
                37,
                "seq_reg_8",
                pins(0, 11),
                pins(0, 8),
                RawComponentParams::default(),
            ),
            comp(
                38,
                "seq_reg_4",
                pins(0, 7),
                pins(8, 4),
                RawComponentParams::default(),
            ),
            comp(
                39,
                "seq_pc_8",
                pins(0, 12),
                pins(12, 9),
                RawComponentParams::default(),
            ),
            comp(
                40,
                "seq_regfile_4x8",
                pins(0, 17),
                pins(21, 16),
                RawComponentParams::default(),
            ),
            comp(
                41,
                "seq_ring_4",
                pins(0, 3),
                pins(37, 4),
                RawComponentParams::default(),
            ),
            comp(
                42,
                "dec_2to4",
                pins(0, 3),
                pins(41, 4),
                RawComponentParams::default(),
            ),
            comp(
                43,
                "dec_3to8",
                pins(0, 4),
                pins(45, 8),
                RawComponentParams::default(),
            ),
            comp(
                44,
                "mux_4to1_8",
                pins(0, 34),
                pins(53, 8),
                RawComponentParams::default(),
            ),
            comp(
                45,
                "mux_8to1_1",
                pins(0, 11),
                pins(61, 1),
                RawComponentParams::default(),
            ),
            comp(
                46,
                "io_ascii_input",
                vec![],
                pins(62, 8),
                RawComponentParams::default(),
            ),
            comp(
                47,
                "io_const_1",
                vec![],
                pins(70, 1),
                RawComponentParams::default(),
            ),
            comp(
                48,
                "io_ascii_input",
                vec![],
                pins(71, 8),
                RawComponentParams {
                    value: Some(0),
                    ..RawComponentParams::default()
                },
            ),
        ],
    };

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("all 11 COMP-037..047 components must validate");
    };
    assert_eq!(validated.components().len(), 12);

    for comp in validated.components() {
        let out_nodes = comp.kind().output_nodes();
        assert_eq!(
            out_nodes.len(),
            usize::from(comp.kind().kind_id().output_arity())
        );
        let mut visited = Vec::new();
        comp.kind().for_each_output_node(|n| visited.push(n));
        assert_eq!(visited.as_slice(), out_nodes.as_slice());
        assert_eq!(
            comp.kind().kind_id().input_pin_names().len(),
            usize::from(comp.kind().kind_id().input_arity())
        );
        assert_eq!(
            comp.kind().kind_id().output_pin_names().len(),
            usize::from(comp.kind().kind_id().output_arity())
        );
    }

    // Verify 16-output SeqRegfile4x8 OutputNodes::from_16
    let rf = &validated.components()[3];
    assert_eq!(rf.kind().kind_id(), ComponentKindId::SeqRegfile4x8);
    assert_eq!(
        rf.kind().output_nodes().as_slice(),
        &(21_u32..37_u32).map(NodeId).collect::<Vec<_>>()
    );
    assert_eq!(
        sim_core::OutputNodes::from_16([
            NodeId(21),
            NodeId(22),
            NodeId(23),
            NodeId(24),
            NodeId(25),
            NodeId(26),
            NodeId(27),
            NodeId(28),
            NodeId(29),
            NodeId(30),
            NodeId(31),
            NodeId(32),
            NodeId(33),
            NodeId(34),
            NodeId(35),
            NodeId(36),
        ]),
        rf.kind().output_nodes()
    );

    // Verify io_ascii_input defaults to ByteValue(65) ('A') when params.value is omitted
    assert_eq!(
        validated.components()[9].kind(),
        &ComponentKind::IoAsciiInput {
            outputs: [
                NodeId(62),
                NodeId(63),
                NodeId(64),
                NodeId(65),
                NodeId(66),
                NodeId(67),
                NodeId(68),
                NodeId(69),
            ],
            default_value: ByteValue(65),
        }
    );
    assert_eq!(
        validated.components()[11].kind(),
        &ComponentKind::IoAsciiInput {
            outputs: [
                NodeId(71),
                NodeId(72),
                NodeId(73),
                NodeId(74),
                NodeId(75),
                NodeId(76),
                NodeId(77),
                NodeId(78),
            ],
            default_value: ByteValue(0),
        }
    );

    // Invalid io_ascii_input value > 255 -> InvalidParam
    let bad_ascii = ValidatedNetlist::try_from(base_netlist(
        8,
        vec![comp(
            1,
            "io_ascii_input",
            vec![],
            pins(0, 8),
            RawComponentParams {
                value: Some(256),
                ..RawComponentParams::default()
            },
        )],
    ));
    match bad_ascii {
        Err(NetlistError::InvalidParam {
            component_id: Some(ComponentId(1)),
            param: "value",
            ..
        }) => {}
        other => panic!("expected InvalidParam for io_ascii_input value=256, got {other:?}"),
    }
}
