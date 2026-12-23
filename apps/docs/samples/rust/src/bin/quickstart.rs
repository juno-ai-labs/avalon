use rally::types::{Addressing, CreateResponseRequest, Message, Participant};

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?; // reads RALLY_BASE_URL and RALLY_API_KEY

    let request = CreateResponseRequest {
        participants: Some(vec![Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")]),
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        ..CreateResponseRequest::new(
            "deepseek/deepseek-v4.1-flash-1214",
            vec![Message::user("Atlas, what is 17 times 23?").with_author("p_maya").into()],
        )
    };
    let response = client.responses().create(&request).await?;

    println!("{}", response.output_text());
    Ok(())
}
