// docs:start
use rally::types::{Addressing, CreateResponseRequest, Item, Message, Participant};
// docs:end

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    // docs:start
    let client = rally::Client::from_env()?;

    let request = CreateResponseRequest {
        participants: Some(vec![Participant::new("p_maya", "Maya"), Participant::new("p_theo", "Theo")]),
        addressing: Some(Addressing { agent_name: Some("Atlas".into()), ..Default::default() }),
        ..CreateResponseRequest::new(
            "deepseek/deepseek-v4.1-flash-1214",
            vec![Message::user("Theo, did the launch email go out?").with_author("p_maya").into()],
        )
    };
    let response = client.responses().create(&request).await?;

    for item in &response.output {
        if let Item::NoReply(no_reply) = item {
            println!("No reply: {}", no_reply.reason);
        }
    }
    // docs:end
    Ok(())
}
